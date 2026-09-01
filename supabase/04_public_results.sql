-- ============================================================================
-- PUBLIC RESULTS ACCESS
--
-- Exposes ONLY published draw results to anonymous visitors, through a single
-- read-only view. Nothing else becomes public: recipients, staff, blast runs,
-- settings and every base table keep their existing staff-only policies.
--
-- Two rules are enforced in the view itself, not in the website, so they cannot
-- be bypassed by anyone calling the API directly:
--   1. Payouts are visible ONLY for today's draws. Older rows return NULL.
--   2. Nothing older than 720 days is returned at all.
--
-- Run once in Supabase -> SQL Editor.
-- ============================================================================

-- Grenada is UTC-4 year round; "today" must mean today in Grenada, not UTC.
create or replace function public.gd_today() returns date
language sql stable as $$
  select ((now() at time zone 'UTC') - interval '4 hours')::date;
$$;

-- ---------------------------------------------------------------- the view
drop view if exists public.public_results;

create view public.public_results
with (security_invoker = off) as   -- runs as owner, so base-table RLS is bypassed
                                   -- ONLY for the safe columns selected here
with daily as (
  select
    d.draw_date, 'play_way'::text as game, d.period,
    d.play_way_draw_no::bigint as draw_number,
    d.play_way_number::text as numbers,
    d.play_way_multiplier as multiplier,
    null::text as free_ticket_letter,
    case when d.draw_date = public.gd_today() then d.play_way_payout end as payout,
    null::numeric as jackpot
  from daily_results d where d.play_way_number is not null
  union all
  select
    d.draw_date, 'pick3', d.period, d.pick3_draw_no::bigint,
    array_to_string(d.pick3_digits, ','), d.pick3_multiplier, null,
    case when d.draw_date = public.gd_today() then d.pick3_payout end, null
  from daily_results d where d.pick3_digits is not null
  union all
  select
    d.draw_date, 'cash4', d.period, d.cash4_draw_no::bigint,
    array_to_string(d.cash4_digits, ','), d.cash4_multiplier, null,
    case when d.draw_date = public.gd_today() then d.cash4_payout end, null
  from daily_results d where d.cash4_digits is not null
),
pops as (
  select
    c.draw_date, 'cash_pop'::text, c.period, c.draw_no::bigint,
    c.number::text, null::text, null::text,
    case when c.draw_date = public.gd_today() then c.payout end, null::numeric
  from cash_pop_results c
  where c.number is not null and coalesce(c.cancelled, false) = false
),
jack as (
  select
    l.draw_date, 'lotto'::text, null::text, l.draw_no::bigint,
    array_to_string(l.numbers, ','), null::text, l.free_ticket_letter,
    null::numeric, l.jackpot_amount
  from lotto_results l where l.numbers is not null
  union all
  select
    s.draw_date, 'super6', null, s.draw_no::bigint,
    array_to_string(s.numbers, ','), null, s.free_ticket_letter,
    null, s.jackpot_amount
  from super6_results s where s.numbers is not null
)
select * from (
  select * from daily
  union all select * from pops
  union all select * from jack
) all_results
-- Hard limit: the public archive covers the last 720 days only.
where draw_date >= public.gd_today() - 720
  and draw_date <= public.gd_today();

-- ------------------------------------------------------------ permissions
-- Anonymous (anon) and signed-in (authenticated) may READ the view. Neither
-- gains any access to the underlying tables.
grant select on public.public_results to anon, authenticated;
grant execute on function public.gd_today() to anon, authenticated;

-- Explicitly ensure no write path exists.
revoke insert, update, delete on public.public_results from anon, authenticated;

-- ------------------------------------------------------------- sanity check
-- Should return rows; payout non-null only for today; nothing older than 720d.
--   select draw_date, game, numbers, payout from public_results
--   order by draw_date desc limit 20;
--   select min(draw_date), max(draw_date), count(*) from public_results;
