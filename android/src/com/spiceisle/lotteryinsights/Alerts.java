package com.spiceisle.lotteryinsights;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.lang.reflect.Constructor;
import java.lang.reflect.Method;
import java.net.HttpURLConnection;
import java.net.URL;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TimeZone;

/**
 * Background result alerts. A periodic job (about every 15 minutes, which is the
 * shortest Android allows) reads today's results from the public results view,
 * compares them with what this phone has already seen, and posts a notification
 * for every new result in the games the signed-in player chose.
 */
public final class Alerts {
    static final String CHANNEL = "results";
    static final int JOB_ID = 4731;
    static final String PREFS = "alerts";

    private Alerts() {}

    static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static boolean enabled(Context c) {
        return prefs(c).getBoolean("enabled", false);
    }

    static Set<String> games(Context c) {
        String csv = prefs(c).getString("games", "");
        Set<String> s = new HashSet<String>();
        if (csv.length() > 0) s.addAll(Arrays.asList(csv.split(",")));
        return s;
    }

    /** Called from the web page whenever the player's alert choices change. */
    static void configure(Context c, boolean on, List<String> gameList) {
        boolean wasOn = enabled(c);
        StringBuilder sb = new StringBuilder();
        for (String g : gameList) { if (sb.length() > 0) sb.append(','); sb.append(g); }
        prefs(c).edit().putBoolean("enabled", on).putString("games", sb.toString()).apply();
        if (on) {
            ensureChannel(c);
            schedule(c);
            if (!wasOn) {
                // Mark everything already posted today as seen so turning alerts on
                // never produces a burst of old results.
                final Context app = c.getApplicationContext();
                new Thread(new Runnable() { public void run() { check(app, true); } }).start();
            }
        } else {
            cancel(c);
        }
    }

    static boolean permissionGranted(Context c) {
        if (Build.VERSION.SDK_INT >= 33) {
            return c.checkSelfPermission("android.permission.POST_NOTIFICATIONS") == PackageManager.PERMISSION_GRANTED;
        }
        if (Build.VERSION.SDK_INT >= 24) {
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            try {
                Method m = NotificationManager.class.getMethod("areNotificationsEnabled");
                return (Boolean) m.invoke(nm);
            } catch (Exception e) { return true; }
        }
        return true;
    }

    /** Notification channel (Android 8+), created by reflection so the app also runs on Android 6 and 7. */
    static void ensureChannel(Context c) {
        if (Build.VERSION.SDK_INT < 26) return;
        try {
            Class<?> nc = Class.forName("android.app.NotificationChannel");
            Constructor<?> ctor = nc.getConstructor(String.class, CharSequence.class, int.class);
            Object ch = ctor.newInstance(CHANNEL, c.getString(R.string.channel_name), 4 /* IMPORTANCE_HIGH */);
            nc.getMethod("setDescription", String.class).invoke(ch, c.getString(R.string.channel_desc));
            nc.getMethod("enableVibration", boolean.class).invoke(ch, true);
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            NotificationManager.class.getMethod("createNotificationChannel", nc).invoke(nm, ch);
        } catch (Exception ignored) { }
    }

    static void schedule(Context c) {
        JobScheduler js = (JobScheduler) c.getSystemService(Context.JOB_SCHEDULER_SERVICE);
        for (JobInfo j : js.getAllPendingJobs()) if (j.getId() == JOB_ID) return;   // already scheduled
        JobInfo job = new JobInfo.Builder(JOB_ID, new ComponentName(c, ResultsJobService.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPersisted(true)
                .setPeriodic(15 * 60 * 1000L)
                .build();
        js.schedule(job);
    }

    static void cancel(Context c) {
        JobScheduler js = (JobScheduler) c.getSystemService(Context.JOB_SCHEDULER_SERVICE);
        js.cancel(JOB_ID);
    }

    static String gdToday() {
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
        f.setTimeZone(TimeZone.getTimeZone("GMT-04:00"));   // Grenada, no daylight saving
        return f.format(new Date());
    }

    static final Map<String, String> GAME_NAMES = new HashMap<String, String>();
    static final Map<String, String> PERIOD_NAMES = new HashMap<String, String>();
    static {
        GAME_NAMES.put("play_way", "Play Way"); GAME_NAMES.put("pick3", "Pick 3");
        GAME_NAMES.put("cash4", "Cash 4"); GAME_NAMES.put("cash_pop", "Cash Pop");
        GAME_NAMES.put("lotto", "Lotto"); GAME_NAMES.put("super6", "Super 6");
        PERIOD_NAMES.put("mid_morning", "mid-morning"); PERIOD_NAMES.put("midday", "midday");
        PERIOD_NAMES.put("mid_afternoon", "mid-afternoon"); PERIOD_NAMES.put("evening", "evening");
        PERIOD_NAMES.put("kick_off", "morning pop"); PERIOD_NAMES.put("lunch", "midday pop");
        PERIOD_NAMES.put("mid_rush", "afternoon pop"); PERIOD_NAMES.put("after_work", "evening pop");
        PERIOD_NAMES.put("prime_time", "night pop");
    }

    static String describe(JSONObject r) {
        String game = r.optString("game");
        String period = r.isNull("period") ? "" : r.optString("period");
        String name = GAME_NAMES.containsKey(game) ? GAME_NAMES.get(game) : game;
        String when = PERIOD_NAMES.containsKey(period) ? PERIOD_NAMES.get(period) : "draw";
        String[] parts = r.optString("numbers").split(",");
        StringBuilder nums = new StringBuilder();
        for (String p : parts) {
            if (nums.length() > 0) nums.append(' ');
            String t = p.trim();
            if (!"pick3".equals(game) && !"cash4".equals(game)) {
                try { t = String.valueOf(Integer.parseInt(t)); } catch (NumberFormatException ignored) { }
            }
            nums.append(t);
        }
        return name + " " + when + ": " + nums;
    }

    /**
     * Fetch today's results and alert on new ones.
     * @param seedOnly remember what is there without alerting (first run / just switched on)
     * @return number of alerts posted
     */
    static synchronized int check(Context c, boolean seedOnly) {
        if (!enabled(c)) return 0;
        String today = gdToday();
        JSONArray rows;
        try {
            String base = c.getString(R.string.results_url);
            String key = c.getString(R.string.results_key);
            URL url = new URL(base + "/rest/v1/public_results?select=draw_date,game,period,numbers,multiplier,free_ticket_letter&draw_date=eq." + today);
            HttpURLConnection con = (HttpURLConnection) url.openConnection();
            con.setConnectTimeout(15000);
            con.setReadTimeout(15000);
            con.setRequestProperty("apikey", key);
            con.setRequestProperty("Accept", "application/json");
            if (con.getResponseCode() != 200) return 0;
            BufferedReader br = new BufferedReader(new InputStreamReader(con.getInputStream(), "UTF-8"));
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null) sb.append(line);
            br.close();
            rows = new JSONArray(sb.toString());
        } catch (Exception e) {
            return 0;
        }

        SharedPreferences p = prefs(c);
        Set<String> seen = new HashSet<String>();
        if (today.equals(p.getString("seen_date", ""))) {
            String s = p.getString("seen_keys", "");
            if (s.length() > 0) seen.addAll(Arrays.asList(s.split(";")));
        }
        boolean seeded = p.getBoolean("seeded", false);

        Set<String> wanted = games(c);
        List<String> fresh = new ArrayList<String>();
        for (int i = 0; i < rows.length(); i++) {
            JSONObject r = rows.optJSONObject(i);
            if (r == null) continue;
            String k = r.optString("game") + "|" + (r.isNull("period") ? "" : r.optString("period"));
            if (seen.contains(k)) continue;
            seen.add(k);
            if (wanted.contains(r.optString("game"))) fresh.add(describe(r));
        }
        StringBuilder keys = new StringBuilder();
        for (String k : seen) { if (keys.length() > 0) keys.append(';'); keys.append(k); }
        p.edit().putString("seen_date", today).putString("seen_keys", keys.toString()).putBoolean("seeded", true).apply();

        if (seedOnly || !seeded || fresh.isEmpty() || !permissionGranted(c)) return 0;
        post(c, fresh);
        return fresh.size();
    }

    @SuppressWarnings("deprecation")
    static void post(Context c, List<String> lines) {
        ensureChannel(c);
        Intent open = new Intent(c, MainActivity.class);
        open.putExtra("hash", "#/results");
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pi = PendingIntent.getActivity(c, 0, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            try {
                b = Notification.Builder.class.getConstructor(Context.class, String.class).newInstance(c, CHANNEL);
            } catch (Exception e) {
                b = new Notification.Builder(c);
            }
        } else {
            b = new Notification.Builder(c);
            b.setPriority(Notification.PRIORITY_HIGH);
            b.setDefaults(Notification.DEFAULT_ALL);
        }
        String title = lines.size() == 1 ? lines.get(0) : lines.size() + " new results";
        String body = lines.size() == 1 ? "Tap to see every result" : join(lines, ", ");
        b.setSmallIcon(R.drawable.ic_notify)
         .setColor(0xFFCE1126)
         .setContentTitle(title)
         .setContentText(body)
         .setAutoCancel(true)
         .setContentIntent(pi)
         .setCategory(Notification.CATEGORY_EVENT);
        if (lines.size() > 1) {
            Notification.InboxStyle st = new Notification.InboxStyle().setBigContentTitle(title);
            for (String l : lines) st.addLine(l);
            b.setStyle(st);
        }
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        nm.notify((int) (System.currentTimeMillis() / 1000 % 100000), b.build());
    }

    static String join(List<String> l, String sep) {
        StringBuilder sb = new StringBuilder();
        for (String s : l) { if (sb.length() > 0) sb.append(sep); sb.append(s); }
        return sb.toString();
    }
}
