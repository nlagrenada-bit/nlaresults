# Spice Isle Lottery Insights

Independent player site and Android app for Grenada lottery draws: live results,
result alerts, Mon to Sat predictions for every draw, number stats, a number
checker, a sponsor carousel, and a private settings page with reports.
**Not affiliated with the National Lotteries Authority of Grenada.**

## What is in this folder

| Path | What it is |
|---|---|
| `index.html`, `css/`, `js/` | The website (no build step) |
| `js/config.js` | **The only file you edit** to connect databases. Keep your filled-in copy safe: future updates will not overwrite it |
| `js/engine.mjs` | Prediction engine, shared by the site, the trainer and the reports |
| `admin/` | Private settings page at `/admin/` |
| `sw.js`, `manifest.webmanifest` | Offline support and browser push alerts |
| `netlify/functions/archive.mjs` | Download endpoint `/api/archive` (unchanged) |
| `netlify/functions/train-predictions.mjs` | Runs every 30 min: retrains on all draws to date, freezes and scores predictions |
| `netlify/functions/notify-results.mjs` | Runs every 2 min: sends browser alerts for new results |
| `supabase/04_*.sql`, `05_*.sql` | Results Desk views (already in place, unchanged) |
| `supabase/app/01_player_app.sql` | Database for the player features (new, separate project) |
| `app/lottery-insights.apk` | The Android app, served to Android visitors |
| `android/` | Android app source and `build.sh` to rebuild it |
| `data/` | Bundled archive, 2018 to 1 Sep 2026. The site tops it up live from the database |

---

## Setup, step by step

You need about 30 minutes. Do the steps in order.

### Step 1. Create the player database (new Supabase project)

Player sign-ups must live in their own project, never in the Results Desk
project, otherwise anyone who signs up could reach staff-only tables.

1. Go to https://supabase.com/dashboard and click **New project**.
   Name it `lottery-insights`, choose a strong database password (save it), region **East US**.
2. When it is ready, open **SQL Editor**, click **New query**, paste the whole of
   `supabase/app/01_player_app.sql`, and click **Run**. You should see "Success".
3. Open **Authentication > Sign In / Providers > Email** and make sure email sign-up is on and **Confirm email** is on.
4. Open **Authentication > URL Configuration**:
   - Site URL: `https://nlaresults.netlify.app` (or your final address)
   - Redirect URLs: add `https://nlaresults.netlify.app/**`
5. Open **Project Settings > API Keys** and copy three things into a notepad:
   - Project URL (looks like `https://abcd1234.supabase.co`)
   - **Publishable** key (`sb_publishable_...`) - safe for the website
   - **Secret** key (`sb_secret_...`) - private, only for Netlify

### Step 2. Connect the website

Open `js/config.js` and fill in the `app` section:

```js
app: {
  url: 'https://abcd1234.supabase.co',
  key: 'sb_publishable_...',
},
```

Never put the secret key in this file.

### Step 3. Netlify environment variables

Netlify > your site > **Site configuration > Environment variables > Add a variable**.
`SUPABASE_URL` and `SUPABASE_ANON_KEY` are already there. Add:

| Key | Value |
|---|---|
| `APP_SUPABASE_URL` | Project URL from step 1.5 |
| `APP_SUPABASE_SERVICE_KEY` | **Secret** key from step 1.5 |
| `VAPID_PUBLIC_KEY` | from `KEEP-PRIVATE/secrets.txt` |
| `VAPID_PRIVATE_KEY` | from `KEEP-PRIVATE/secrets.txt` |
| `VAPID_SUBJECT` | `mailto:` followed by a contact email, e.g. `mailto:you@example.com` |

### Step 4. Upload to GitHub (this deploys the site)

Netlify rebuilds automatically when GitHub changes. Use one of the methods in
"Uploading to GitHub" below. Upload **every** file in this folder, including the
new folders (`js/`, `css/`, `admin/`, `app/`, `android/`, `netlify/lib/`,
`assets/fonts/`, `assets/icons/`). Old logo files that were removed should be
deleted on GitHub too (GitHub Desktop does this for you).

### Step 5. Make yourself an admin

1. Open the site, tap **Sign in**, create an account with your email, confirm it from the email.
2. In Supabase **SQL Editor** run (with your email):
   ```sql
   insert into public.app_admins (user_id)
   select id from auth.users where email = 'you@example.com'
   on conflict do nothing;
   ```
3. Open `https://nlaresults.netlify.app/admin/` and sign in. You now have Reports,
   Sponsors, Site switches, Players and Prediction accuracy.

### Step 6. Check the scheduled jobs

Netlify > **Logs > Functions**. Within 30 minutes `train-predictions` should log
"trained on ... draws; stored ... predictions". `notify-results` logs every 2
minutes ("nothing new" is normal). Its very first run records today's results
without alerting, so nobody gets a flood.

---

## Uploading to GitHub (GitHub Desktop)

1. Install GitHub Desktop from https://desktop.github.com and sign in with the
   account that can access `nlagrenada-bit`.
2. **File > Clone repository**. On the **GitHub.com** tab type `nlaresults` in
   the filter box, select `nlagrenada-bit/nlaresults`, choose a folder, click **Clone**.
   (If the list is empty, the URL tab also works: paste
   `https://github.com/nlagrenada-bit/nlaresults`.)
3. In File Explorer, open the cloned folder. **Delete everything in it except the
   hidden `.git` folder**, then copy in everything from this zip's `nlaresults-main` folder.
4. If you already filled in `js/config.js`, make sure your filled-in copy is the one in the folder.
5. Back in GitHub Desktop you will see the changes. Type a summary such as
   `Player app, predictions for every draw, alerts, sponsors, admin` and click **Commit to main**.
6. Click **Push origin**. Netlify deploys in a minute or two.

---

## The Android app

- `app/lottery-insights.apk` is signed and ready. Android visitors see a
  **Get the Android app** button; you can also share the link
  `https://nlaresults.netlify.app/app/lottery-insights.apk`.
- First install: Android asks to allow installs from the browser. That is normal
  for apps outside the Play Store.
- The app shows the live website, so site changes reach the app instantly with no reinstall.
- Alerts: sign in inside the app, go to **Me**, tap **Turn on alerts here** and allow
  notifications. The phone then checks for new results in the background about
  every 15 minutes (the shortest interval Android allows), even when the app is closed.
- To change the website address the app opens, edit `android/res/values/strings.xml`
  (`site_url`), raise `versionCode` and `versionName` in `android/AndroidManifest.xml`,
  then rebuild:
  ```bash
  KEYSTORE=/path/to/release.jks KS_PASS='password from secrets.txt' ./android/build.sh
  ```
- **Keep `release.jks` and its password safe and backed up.** Every future update must
  be signed with the same key or phones will refuse to install it over the old one.

## How predictions stay current

The site and the trainer both use the bundled archive plus every newer row from
the live `public_archive` view, so the models always train up to the latest
published result. The trainer stores each prediction and stops changing it 10
minutes before its draw; after the draw it scores it. The public track record and
the admin accuracy report come from those frozen predictions, compared with
pure chance.

## Photo credits

All photos are of Grenada, from Unsplash, used under the Unsplash License and
credited on each page and on the About page: Hugh Whyte (@opixels) and Kenrick
Baksh (@kenrick). Fonts: Big Shoulders Display and Atkinson Hyperlegible, SIL
Open Font License (see `assets/fonts/OFL-NOTICE.txt`).
