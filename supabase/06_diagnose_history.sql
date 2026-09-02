-- ============================================================================
-- Why don't older results appear on the public page?
--
-- The page can only show what is in the database. The 720-day window currently
-- reaches back to 2024-09-11, so October 2024 SHOULD be visible — if the rows
-- exist. Run these to find out what is actually there.
-- ============================================================================

-- 1. What date range does each results table actually hold?
select 'daily_results'    as table, count(*) as rows,
       min(draw_date) as earliest, max(draw_date) as latest from daily_results
union all
select 'cash_pop_results', count(*), min(draw_date), max(draw_date) from cash_pop_results
union all
select 'lotto_results',    count(*), min(draw_date), max(draw_date) from lotto_results
union all
select 'super6_results',   count(*), min(draw_date), max(draw_date) from super6_results;

-- If "earliest" is later than 2024-09-11, the older draws were never imported.
-- Fix: re-run scripts/import-history.mjs in the APP repo with the full export
-- files, then these dates will extend backwards and the page follows
-- automatically.


-- 2. What does the public view expose right now?
select count(*) as rows_public,
       min(draw_date) as earliest_public,
       max(draw_date) as latest_public
from public_results;


-- 3. Which days in the window actually have data? (spot the gaps)
select draw_date, count(*) as draws
from public_results
group by draw_date
order by draw_date
limit 40;


-- 4. Specifically: is October 2024 present?
select draw_date, game, count(*) as draws
from public_results
where draw_date between '2024-10-01' and '2024-10-31'
group by draw_date, game
order by draw_date;
-- No rows = October 2024 is not in the database, which is the cause.


-- ============================================================================
-- OPTIONAL: widen the public window beyond 720 days
--
-- Only useful once the older data is actually imported. Change 720 to the
-- number of days you want (1095 = 3 years, 1460 = 4 years), then re-run
-- 04_public_results.sql with the same number.
-- ============================================================================
-- In 04_public_results.sql, edit this line:
--     where draw_date >= public.gd_today() - 720
-- and set MAX_DAYS_BACK in index.html to match.
