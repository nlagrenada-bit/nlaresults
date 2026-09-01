-- ============================================================================
-- PUBLIC ARCHIVE VIEW  (for the download endpoint)
--
-- Separate from public_results, which powers the day-by-day browser and is
-- capped at 720 days. This one covers the FULL history so downloads stay
-- current automatically — but it NEVER exposes payouts, for any day.
--
-- Winning numbers are a public record; payout figures are not published
-- historically. Keeping the two views apart means the day browser can show
-- today's payouts while the bulk archive can never leak them.
--
-- Run after 04_public_results.sql.
-- ============================================================================

drop view if exists public.public_archive;

create view public.public_archive
with (security_invoker = off) as
with daily as (
  select d.draw_date, d.period, 'play_way'::text as game,
         d.play_way_draw_no::bigint as draw_number,
         d.play_way_number::text as numbers,
         d.play_way_multiplier as multiplier,
         null::text as free_ticket_letter,
         null::numeric as jackpot
  from daily_results d where d.play_way_number is not null
  union all
  select d.draw_date, d.period, 'pick3', d.pick3_draw_no::bigint,
         array_to_string(d.pick3_digits, ','), d.pick3_multiplier, null, null
  from daily_results d where d.pick3_digits is not null
  union all
  select d.draw_date, d.period, 'cash4', d.cash4_draw_no::bigint,
         array_to_string(d.cash4_digits, ','), d.cash4_multiplier, null, null
  from daily_results d where d.cash4_digits is not null
),
pops as (
  select c.draw_date, c.period, 'cash_pop'::text, c.draw_no::bigint,
         c.number::text, null::text, null::text, null::numeric
  from cash_pop_results c
  where c.number is not null and coalesce(c.cancelled, false) = false
),
jack as (
  select l.draw_date, null::text, 'lotto'::text, l.draw_no::bigint,
         array_to_string(l.numbers, ','), null::text, l.free_ticket_letter, l.jackpot_amount
  from lotto_results l where l.numbers is not null
  union all
  select s.draw_date, null, 'super6', s.draw_no::bigint,
         array_to_string(s.numbers, ','), null, s.free_ticket_letter, s.jackpot_amount
  from super6_results s where s.numbers is not null
)
select * from (
  select * from daily
  union all select * from pops
  union all select * from jack
) a
where draw_date <= public.gd_today();     -- never expose a future-dated row

grant select on public.public_archive to anon, authenticated;
revoke insert, update, delete on public.public_archive from anon, authenticated;

-- Index help for the download endpoint's date/game filtering.
create index if not exists daily_results_date_idx    on daily_results (draw_date);
create index if not exists cash_pop_results_date_idx on cash_pop_results (draw_date);
create index if not exists lotto_results_date_idx    on lotto_results (draw_date);
create index if not exists super6_results_date_idx   on super6_results (draw_date);

-- Sanity check:
--   select count(*), min(draw_date), max(draw_date) from public_archive;
--   select * from public_archive limit 5;   -- no payout column at all
