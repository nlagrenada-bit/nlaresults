-- Spicy Numbers: rename the lottery predictions table to nla_predictions
-- -----------------------------------------------------------------------
-- Run this in the Spicy Numbers player database (the one in js/config.js app.url).
-- It is safe to run more than once. It does NOT touch any table called
-- "predictions" that belongs to another app, so it will not affect PitchBoard.
--
-- What it does:
--   1. Creates the renamed table nla_predictions (if it is not there yet).
--   2. Points the admin "Prediction accuracy" report at the renamed table.
-- The scheduled trainer refills nla_predictions within 30 minutes, and the
-- live record rebuilds over the following days.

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

-- Point the report at the renamed table.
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

-- OPTIONAL: if you already had a Spicy Numbers "predictions" table with scored
-- history you want to keep, and it is the lottery one (it has a "game" column),
-- copy its rows across, then drop it. Only run these two lines if that is true:
--   insert into public.nla_predictions select * from public.predictions on conflict do nothing;
--   drop table public.predictions;
