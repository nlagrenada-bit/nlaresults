# NLA Public Results Site

Public results page for the National Lotteries Authority of Grenada. Deploys as
its own Netlify site (nlaresults.netlify.app), later pointed at a DNS name such
as results.nla.gd.

## Deploy — in this order

1. **Run the SQL in the Supabase SQL editor FIRST:**
   - `supabase/04_public_results.sql` — day browser (720 days, payouts today only)
   - `supabase/05_public_archive.sql` — download archive (all history, never payouts)
2. Create a new Netlify site from this folder.
3. Set the two environment variables below, then deploy.
4. Point your DNS name at the Netlify site.
5. **Copy the brand assets** from the main app (logos and Play Way symbols):

       ./copy-assets.sh /path/to/nlaemailblast
       git add assets && git commit -m "Add brand assets" && git push

   The page works without them — images remove themselves if missing — but the
   NLA logo, the six game logos and the Play Way symbols come from the app repo.
   The background (`assets/balls-bg.svg`) is already included: original artwork,
   no stock imagery.

## Environment variables

    SUPABASE_URL       = https://wynigmiquitkuujgviqg.supabase.co
    SUPABASE_ANON_KEY  = sb_publishable_...      (the publishable key)

The publishable key is safe here — it can only read the two public views.

## What is public, and what is not

The site reads exactly two views. Both enforce their rules IN THE DATABASE, so
they cannot be bypassed by calling the API directly:

- `public_results` — payouts appear ONLY for the current day; nothing older than
  720 days is returned at all.
- `public_archive` — full history for downloads, with NO payout figures ever.

Recipients, staff, blast history and settings stay staff-only and are not
reachable with the publishable key.

## Everything updates automatically

**Day-by-day results** come live from Supabase, so the page updates as the
Results Desk app publishes each draw. Today's view refreshes itself every 90
seconds. No deploy needed.

**Downloads are generated live too.** `/api/archive` queries the database at
request time, so filtered exports and the per-year links are always current —
there is no archive file to go stale and nothing to regenerate on a schedule.
Responses are cached at the CDN edge for an hour, so repeat downloads of the
same filter don't hit the database.

The bundled files in `data/` are a **fallback only**: if the function is
unavailable, the page filters those in the browser instead and says so. They
also power the frequency chart.

## Files

- `index.html` — the entire site, no build step
- `netlify/functions/archive.mjs` — live download endpoint (`/api/archive`)
- `data/nla-results-<year>.csv` — bundled fallback archive, 2018 to present
- `data/nla-results-all.csv` / `.json` — bundled fallback (22,587 draws)
- `data/frequency.json` — precomputed frequency counts per game

## Excel and leading zeros

Every CSV field is quoted and files carry a UTF-8 BOM, but Excel can still strip
leading zeros. The page tells visitors to choose "Do not convert" / import as
Text. A Pick 3 result of 0,0,4 must not become 4.
