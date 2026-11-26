package com.spiceisle.lotteryinsights;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.DownloadListener;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * Shows the live website full screen. The site detects the app from the
 * "SILApp/" user-agent tag, switches to the tab bar layout, and talks to the
 * phone through the SILNative bridge to turn result alerts on and off.
 */
public class MainActivity extends Activity {
    static final String VERSION = "1.0.0";
    static final int REQ_NOTIFY = 7;
    WebView web;
    View splash;
    String site;
    boolean loadedOnce = false;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        site = getString(R.string.site_url);

        FrameLayout root = new FrameLayout(this);
        web = new WebView(this);
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        splash = new View(this);
        splash.setBackgroundResource(R.drawable.splash);
        root.addView(splash, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setSupportZoom(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setUserAgentString(s.getUserAgentString() + " SILApp/" + VERSION);

        web.addJavascriptInterface(new Bridge(), "SILNative");
        web.setWebChromeClient(new WebChromeClient());   // enables alert/confirm/prompt dialogs
        web.setWebViewClient(new Client());
        web.setDownloadListener(new DownloadListener() {
            public void onDownloadStart(String url, String ua, String cd, String mime, long len) {
                if (url.startsWith("http")) openExternal(url);
            }
        });

        if (state != null) web.restoreState(state);
        else web.loadUrl(site + "/?app=android" + hashFrom(getIntent(), "#/"));
    }

    String hashFrom(Intent i, String fallback) {
        String h = i == null ? null : i.getStringExtra("hash");
        return h != null && h.startsWith("#/") ? h : fallback;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        String h = hashFrom(intent, null);
        if (h != null) web.loadUrl(site + "/?app=android" + h);
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        if (Alerts.enabled(this)) Alerts.schedule(this);
        if (loadedOnce) web.evaluateJavascript("window.dispatchEvent(new Event('focus'))", null);
    }

    @Override
    protected void onPause() {
        web.onPause();
        super.onPause();
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        if (code != REQ_NOTIFY) return;
        final String r = Alerts.permissionGranted(this) ? "granted" : "denied";
        web.evaluateJavascript("window.onNativePermission && window.onNativePermission('" + r + "')", null);
    }

    void openExternal(String url) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
        } catch (ActivityNotFoundException ignored) { }
    }

    class Client extends WebViewClient {
        @Override
        @SuppressWarnings("deprecation")
        public boolean shouldOverrideUrlLoading(WebView view, String url) {
            Uri u = Uri.parse(url);
            String host = u.getHost();
            if (url.startsWith("file:///android_asset/")) return false;
            if (host != null && host.equals(Uri.parse(site).getHost())) return false;   // our own pages stay inside
            openExternal(url);                                                         // sponsors, credits, email
            return true;
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) { }

        @Override
        public void onPageFinished(WebView view, String url) {
            loadedOnce = true;
            if (splash.getVisibility() == View.VISIBLE) {
                splash.animate().alpha(0f).setDuration(250).withEndAction(new Runnable() {
                    public void run() { splash.setVisibility(View.GONE); }
                });
            }
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
            if (req.isForMainFrame()) view.loadUrl("file:///android_asset/offline.html");
        }
    }

    /** Methods the website can call: window.SILNative.* */
    class Bridge {
        @JavascriptInterface
        public void setAlerts(String json) {
            try {
                JSONObject o = new JSONObject(json);
                boolean on = o.optBoolean("enabled", false);
                JSONArray g = o.optJSONArray("games");
                List<String> games = new ArrayList<String>();
                if (g != null) for (int i = 0; i < g.length(); i++) games.add(g.optString(i));
                Alerts.configure(MainActivity.this, on && !games.isEmpty(), games);
            } catch (Exception ignored) { }
        }

        @JavascriptInterface
        public String getAlertState() {
            try {
                JSONObject o = new JSONObject();
                String perm;
                if (Alerts.permissionGranted(MainActivity.this)) perm = "granted";
                else if (Build.VERSION.SDK_INT >= 33 && Alerts.prefs(MainActivity.this).getBoolean("asked", false)
                        && !shouldShowRequestPermissionRationale("android.permission.POST_NOTIFICATIONS")) perm = "denied";
                else if (Build.VERSION.SDK_INT < 33) perm = "denied";
                else perm = "default";
                o.put("permission", perm);
                o.put("enabled", Alerts.enabled(MainActivity.this));
                o.put("games", new JSONArray(Alerts.games(MainActivity.this)));
                return o.toString();
            } catch (Exception e) { return "{\"permission\":\"default\"}"; }
        }

        @JavascriptInterface
        public void requestNotificationPermission() {
            runOnUiThread(new Runnable() {
                public void run() {
                    if (Build.VERSION.SDK_INT >= 33 && !Alerts.permissionGranted(MainActivity.this)) {
                        Alerts.prefs(MainActivity.this).edit().putBoolean("asked", true).apply();
                        requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, REQ_NOTIFY);
                    } else {
                        onRequestPermissionsResult(REQ_NOTIFY, new String[0], new int[0]);
                    }
                }
            });
        }

        @JavascriptInterface
        public void checkNow() {
            new Thread(new Runnable() {
                public void run() { Alerts.check(getApplicationContext(), false); }
            }).start();
        }

        @JavascriptInterface
        public void openExternal(final String url) {
            if (url != null && (url.startsWith("https://") || url.startsWith("mailto:")))
                runOnUiThread(new Runnable() { public void run() { MainActivity.this.openExternal(url); } });
        }

        @JavascriptInterface
        public void reload() {
            runOnUiThread(new Runnable() { public void run() { web.loadUrl(site + "/?app=android#/"); } });
        }

        @JavascriptInterface
        public String appVersion() { return VERSION; }
    }
}
