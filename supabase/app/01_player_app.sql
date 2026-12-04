-- ============================================================================
-- PLAYER APP DATABASE  (run in the NEW, separate Supabase project)
--
-- Why a separate project: player sign-ups must never share a login pool with
-- the staff Results Desk. If players could sign up in the Results Desk project,
-- any table that trusts "signed in" would become readable to the public.
-- This project holds only player-site data:
--
--   app_admins          who may open the private settings page (/admin/)
--   site_settings       switches such as the sponsor carousel, announcement bar
--   sponsors            the sponsor carousel slides
--   player_profiles     one row per signed-up player: alert games, preferences
--   push_subscriptions  browser push endpoints for signed-in players
--   analytics_events    anonymous usage events for reporting (no direct access)
--   predictions         stored predictions, frozen 10 minutes before each draw,
--                       then scored against the real result (public track record)
--   notified_draws      which results have already triggered alerts
--
-- Run once in Supabase -> SQL Editor. Safe to re-run.
-- ============================================================================

create extension if not exists pgcrypto;

-- -------------------------------------------------------------------- admins
create table if not exists public.app_admins (
  user_id  uuid primary key references auth.users(id) on delete cascade,
  added_at timestamptz not null default now()
);
alter table public.app_admins enable row level security;
-- No policies: nobody can read or change this table through the API.

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.app_admins where user_id = auth.uid());
$$;
revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to anon, authenticated;

-- ----------------------------------------------------------------- settings
create table if not exists public.site_settings (
  key        text primary key check (key ~ '^[a-z_]{2,40}$'),
  value      jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
alter table public.site_settings enable row level security;

drop policy if exists "settings readable" on public.site_settings;
create policy "settings readable" on public.site_settings
  for select to anon, authenticated using (true);
drop policy if exists "settings admin write" on public.site_settings;
create policy "settings admin write" on public.site_settings
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

insert into public.site_settings (key, value) values
  ('sponsors_enabled',     'false'),
  ('sponsor_seconds',      '6'),
  ('predictions_enabled',  'true'),
  ('announcement',         '{"enabled": false, "text": "", "link": ""}'),
  ('alerts_enabled',       'true'),
  ('multix_promo',         '{"play_way": "auto", "pick3": "auto", "cash4": "auto"}')
on conflict (key) do nothing;

-- ----------------------------------------------------------------- sponsors
create table if not exists public.sponsors (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (length(name) between 1 and 80),
  tagline     text check (length(tagline) <= 160),
  cta_label   text not null default 'Visit sponsor' check (length(cta_label) <= 30),
  link_url    text check (link_url is null or link_url ~ '^https://'),
  image_url   text check (image_url is null or image_url ~ '^https://'),
  bg_color    text not null default '#0B4F6C' check (bg_color ~ '^#[0-9A-Fa-f]{6}$'),
  text_color  text not null default '#FFFFFF' check (text_color ~ '^#[0-9A-Fa-f]{6}$'),
  placement   text not null default 'all' check (placement in ('all','home','results','predictions')),
  active      boolean not null default true,
  sort_order  int not null default 0,
  starts_on   date,
  ends_on     date,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
alter table public.sponsors enable row level security;

-- The public sees a sponsor only when: the carousel is switched on, the sponsor
-- is active, and today falls inside its run dates. Enforced here, not in the page.
drop policy if exists "sponsors public" on public.sponsors;
create policy "sponsors public" on public.sponsors
  for select to anon, authenticated using (
    active
    and (starts_on is null or starts_on <= (now() at time zone 'America/Grenada')::date)
    and (ends_on   is null or ends_on   >= (now() at time zone 'America/Grenada')::date)
    and exists (select 1 from public.site_settings s
                where s.key = 'sponsors_enabled' and s.value = 'true'::jsonb)
  );
drop policy if exists "sponsors admin read" on public.sponsors;
create policy "sponsors admin read" on public.sponsors
  for select to authenticated using (public.is_admin());
drop policy if exists "sponsors admin write" on public.sponsors;
create policy "sponsors admin write" on public.sponsors
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- Sponsor artwork: public bucket, only admins may upload or delete.
insert into storage.buckets (id, name, public)
values ('sponsor-images', 'sponsor-images', true)
on conflict (id) do nothing;

drop policy if exists "sponsor images admin insert" on storage.objects;
create policy "sponsor images admin insert" on storage.objects
  for insert to authenticated with check (bucket_id = 'sponsor-images' and public.is_admin());
drop policy if exists "sponsor images admin update" on storage.objects;
create policy "sponsor images admin update" on storage.objects
  for update to authenticated using (bucket_id = 'sponsor-images' and public.is_admin());
drop policy if exists "sponsor images admin delete" on storage.objects;
create policy "sponsor images admin delete" on storage.objects
  for delete to authenticated using (bucket_id = 'sponsor-images' and public.is_admin());

-- ------------------------------------------------------------------ players
create table if not exists public.player_profiles (
  user_id        uuid primary key references auth.users(id) on delete cascade,
  display_name   text check (length(display_name) <= 60),
  alerts_enabled boolean not null default true,
  alert_games    text[] not null default array['play_way','pick3','cash4','cash_pop','lotto','super6'],
  saved_numbers  jsonb not null default '[]'::jsonb,
  last_platform  text check (last_platform in ('web','android','ios')),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint alert_games_valid check (
    alert_games <@ array['play_way','pick3','cash4','cash_pop','lotto','super6']),
  constraint saved_numbers_size check (pg_column_size(saved_numbers) < 8000)
);
alter table public.player_profiles enable row level security;

drop policy if exists "own profile read" on public.player_profiles;
create policy "own profile read" on public.player_profiles
  for select to authenticated using (user_id = auth.uid() or public.is_admin());
drop policy if exists "own profile insert" on public.player_profiles;
create policy "own profile insert" on public.player_profiles
  for insert to authenticated with check (user_id = auth.uid());
drop policy if exists "own profile update" on public.player_profiles;
create policy "own profile update" on public.player_profiles
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Every new sign-up gets a profile automatically.
create or replace function public.handle_new_player() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.player_profiles (user_id, display_name)
  values (new.id, left(coalesce(new.raw_user_meta_data->>'display_name', ''), 60))
  on conflict (user_id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_player();

-- Players can delete their own account (profile and alert devices go with it).
create or replace function public.delete_my_account() returns void
language plpgsql security definer set search_path = public, auth as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  delete from auth.users where id = auth.uid();
end $$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- ------------------------------------------------------- push subscriptions
create table if not exists public.push_subscriptions (
  id          bigserial primary key,
  user_id     uuid not null references auth.users(id) on delete cascade,
  endpoint    text not null unique check (endpoint ~ '^https://'),
  p256dh      text not null,
  auth        text not null,
  user_agent  text,
  created_at  timestamptz not null default now(),
  last_ok_at  timestamptz,
  fail_count  int not null default 0
);
alter table public.push_subscriptions enable row level security;
drop policy if exists "own subs" on public.push_subscriptions;
create policy "own subs" on public.push_subscriptions
  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- --------------------------------------------------------------- analytics
create table if not exists public.analytics_events (
  id          bigserial primary key,
  created_at  timestamptz not null default now(),
  event       text not null,
  view        text,
  game        text,
  sponsor_id  uuid,
  session_id  text,
  user_id     uuid,
  platform    text,
  meta        jsonb
);
create index if not exists analytics_events_time_idx  on public.analytics_events (created_at);
create index if not exists analytics_events_event_idx on public.analytics_events (event, created_at);
alter table public.analytics_events enable row level security;
-- No policies: written only through log_event(), read only through admin reports.

create or replace function public.log_event(
  p_event text, p_view text default null, p_game text default null,
  p_sponsor uuid default null, p_session text default null,
  p_platform text default 'web', p_meta jsonb default null
) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_event not in ('page_view','app_open','sponsor_impression','sponsor_click',
                     'prediction_view','check_numbers','signup','alerts_on','alerts_off',
                     'download','share') then
    return;
  end if;
  if p_meta is not null and pg_column_size(p_meta) > 2000 then p_meta := null; end if;
  insert into public.analytics_events (event, view, game, sponsor_id, session_id, user_id, platform, meta)
  values (p_event, left(p_view, 40), left(p_game, 20), p_sponsor, left(p_session, 64),
          auth.uid(), case when p_platform in ('web','android','ios') then p_platform else 'web' end,
          p_meta);
end $$;
revoke all on function public.log_event(text,text,text,uuid,text,text,jsonb) from public;
grant execute on function public.log_event(text,text,text,uuid,text,text,jsonb) to anon, authenticated;

-- --------------------------------------------------------------- predictions
create table if not exists public.nla_predictions (
  game          text not null,
  draw_date     date not null,
  period        text not null default '',
  numbers       text not null,
  alternates    text,
  score         int,
  model_version text not null,
  data_through  text,
  generated_at  timestamptz not null default now(),
  actual        text,
  hits          int,
  exact         boolean,
  scored_at     timestamptz,
  primary key (game, draw_date, period)
);
alter table public.nla_predictions enable row level security;
drop policy if exists "nla_predictions public" on public.nla_predictions;
create policy "nla_predictions public" on public.nla_predictions
  for select to anon, authenticated using (true);
-- Written only by the scheduled trainer with the service key.

create table if not exists public.notified_draws (
  draw_key    text primary key,
  game        text not null,
  draw_date   date not null,
  period      text,
  numbers     text,
  notified_at timestamptz not null default now(),
  push_sent   int not null default 0
);
alter table public.notified_draws enable row level security;

-- ================================================================ reporting
-- Every report function checks is_admin() first and returns nothing otherwise.

create or replace function public.admin_overview(p_days int default 30) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare since timestamptz := now() - make_interval(days => greatest(1, least(p_days, 730)));
        r jsonb;
begin
  if not public.is_admin() then raise exception 'not authorised'; end if;
  select jsonb_build_object(
    'page_views',      (select count(*) from analytics_events where event = 'page_view' and created_at >= since),
    'visitors',        (select count(distinct session_id) from analytics_events where created_at >= since),
    'app_opens',       (select count(*) from analytics_events where event = 'app_open' and created_at >= since),
    'app_visitors',    (select count(distinct session_id) from analytics_events where platform = 'android' and created_at >= since),
    'checks',          (select count(*) from analytics_events where event = 'check_numbers' and created_at >= since),
    'sponsor_views',   (select count(*) from analytics_events where event = 'sponsor_impression' and created_at >= since),
    'sponsor_clicks',  (select count(*) from analytics_events where event = 'sponsor_click' and created_at >= since),
    'players_total',   (select count(*) from player_profiles),
    'players_new',     (select count(*) from player_profiles where created_at >= since),
    'alerts_on',       (select count(*) from player_profiles where alerts_enabled),
    'push_devices',    (select count(*) from push_subscriptions),
    'alerts_by_game',  (select coalesce(jsonb_object_agg(g, n), '{}'::jsonb) from (
                          select unnest(alert_games) g, count(*) n from player_profiles
                          where alerts_enabled group by 1) x),
    'notified_draws',  (select count(*) from notified_draws where notified_at >= since),
    'pushes_sent',     (select coalesce(sum(push_sent), 0) from notified_draws where notified_at >= since)
  ) into r;
  return r;
end $$;

create or replace function public.admin_daily(p_days int default 30)
returns table (day date, page_views bigint, visitors bigint, app_opens bigint, signups bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not authorised'; end if;
  return query
  with days as (
    select generate_series(((now() at time zone 'America/Grenada')::date - (least(p_days, 365) - 1)),
                           (now() at time zone 'America/Grenada')::date, interval '1 day')::date as d
  )
  select d,
    (select count(*) from analytics_events e where e.event = 'page_view'
       and (e.created_at at time zone 'America/Grenada')::date = d),
    (select count(distinct e.session_id) from analytics_events e
       where (e.created_at at time zone 'America/Grenada')::date = d),
    (select count(*) from analytics_events e where e.event = 'app_open'
       and (e.created_at at time zone 'America/Grenada')::date = d),
    (select count(*) from player_profiles p where (p.created_at at time zone 'America/Grenada')::date = d)
  from days order by d;
end $$;

create or replace function public.admin_views(p_days int default 30)
returns table (view text, views bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not authorised'; end if;
  return query
  select coalesce(e.view, 'home'), count(*) from analytics_events e
  where e.event = 'page_view' and e.created_at >= now() - make_interval(days => least(p_days, 730))
  group by 1 order by 2 desc;
end $$;

create or replace function public.admin_sponsor_report(p_days int default 30)
returns table (sponsor_id uuid, name text, active boolean, impressions bigint, clicks bigint, ctr numeric)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not authorised'; end if;
  return query
  select s.id, s.name, s.active,
    count(*) filter (where e.event = 'sponsor_impression'),
    count(*) filter (where e.event = 'sponsor_click'),
    round(100.0 * count(*) filter (where e.event = 'sponsor_click')
          / nullif(count(*) filter (where e.event = 'sponsor_impression'), 0), 2)
  from sponsors s
  left join analytics_events e on e.sponsor_id = s.id
       and e.created_at >= now() - make_interval(days => least(p_days, 730))
  group by s.id, s.name, s.active order by 4 desc;
end $$;

create or replace function public.admin_prediction_report(p_days int default 90)
returns table (game text, scored bigint, avg_hits numeric, exact_wins bigint, last_scored date)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  if not public.is_admin() then raise exception 'not authorised'; end if;
  return query
  select p.game, count(*), round(avg(p.hits)::numeric, 3), count(*) filter (where p.exact), max(p.draw_date)
  from nla_predictions p
  where p.scored_at is not null
    and p.draw_date >= (now() at time zone 'America/Grenada')::date - least(p_days, 730)
  group by p.game order by p.game;
end $$;

create or replace function public.admin_players(p_limit int default 200, p_offset int default 0)
returns table (user_id uuid, email text, display_name text, created_at timestamptz,
               last_sign_in timestamptz, alerts_enabled boolean, alert_games text[],
               last_platform text, push_devices bigint)
language plpgsql stable security definer set search_path = public, auth as $$
begin
  if not public.is_admin() then raise exception 'not authorised'; end if;
  return query
  select p.user_id, u.email::text, p.display_name, p.created_at, u.last_sign_in_at,
         p.alerts_enabled, p.alert_games, p.last_platform,
         (select count(*) from push_subscriptions s where s.user_id = p.user_id)
  from player_profiles p join auth.users u on u.id = p.user_id
  order by p.created_at desc limit least(p_limit, 1000) offset greatest(p_offset, 0);
end $$;

do $$ declare f text; begin
  foreach f in array array[
    'admin_overview(int)','admin_daily(int)','admin_views(int)',
    'admin_sponsor_report(int)','admin_prediction_report(int)','admin_players(int,int)']
  loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

-- ============================================================================
-- LAST STEP: make yourself an admin. Sign up once on the site (or create the
-- user in Authentication -> Users), then run this with your email address:
--
--   insert into public.app_admins (user_id)
--   select id from auth.users where email = 'ddarbeau@nla.gd'
--   on conflict do nothing;
-- ============================================================================
