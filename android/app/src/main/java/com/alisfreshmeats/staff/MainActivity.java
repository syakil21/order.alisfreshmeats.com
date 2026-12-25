package com.alisfreshmeats.staff;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONTokener;

/**
 * The staff dashboard (order.alisfreshmeats.com/admin.html) inside the app. Once someone logs in there,
 * the app takes their login and starts {@link AlertService}, which rings for new orders.
 */
public class MainActivity extends Activity {
    private static final String HOST = Uri.parse(AlertService.SITE).getHost();
    private WebView web;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private boolean askedNotify, askedBattery, askedFullScreen;

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setUserAgentString(s.getUserAgentString() + " AliOrdersApp/1");
        web.setWebChromeClient(new WebChromeClient()); // shows the dashboard's confirm and prompt boxes
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                // our pages stay in the app; phone calls, WhatsApp, maps, Lalamove and sticker PDFs open in their own apps
                if (HOST.equals(u.getHost()) && !String.valueOf(u.getPath()).startsWith("/api/")) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) {}
                return true;
            }
            @Override public void onPageFinished(WebView v, String url) { syncLogin(); }
        });
        setContentView(web);
        web.loadUrl(pageFor(getIntent()));
    }

    @Override protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        if (i.getStringExtra("order") != null) web.loadUrl(pageFor(i));
    }

    private String pageFor(Intent i) {
        String id = i == null ? null : i.getStringExtra("order");
        return AlertService.SITE + "/admin.html" + (id != null ? "#order=" + id : "");
    }

    @Override protected void onResume() {
        super.onResume();
        ui.post(loginCheck);
        askNextPermission();
    }
    @Override protected void onPause() { ui.removeCallbacks(loginCheck); super.onPause(); }

    @Override public void onBackPressed() { if (web.canGoBack()) web.goBack(); else super.onBackPressed(); }

    // Logging in or out happens in the dashboard page; check every few seconds while the app is open.
    private final Runnable loginCheck = new Runnable() {
        @Override public void run() { syncLogin(); ui.postDelayed(this, 4000); }
    };

    // "" = the dashboard is loaded and nobody is logged in; null = can't tell yet (page loading, no internet)
    private static final String READ_LOGIN = "(location.host === '" + HOST + "' && document.readyState === 'complete')"
            + " ? (localStorage.getItem('afm_admin') || '') : null";

    private void syncLogin() {
        web.evaluateJavascript(READ_LOGIN, v -> {
            Object o;
            try { o = new JSONTokener(v).nextValue(); } catch (Exception e) { return; }
            if (!(o instanceof String)) return;
            String token = (String) o, had = AlertService.token(this);
            if (token.isEmpty()) { // logged out in the dashboard
                if (had != null) { AlertService.prefs(this).edit().remove("token").apply(); AlertService.stop(this); }
                return;
            }
            if (token.equals(AlertService.prefs(this).getString("rejected", null))) return; // expired login
            if (!token.equals(had)) AlertService.prefs(this).edit().putString("token", token).apply();
            if (!AlertService.running) AlertService.start(this);
        });
    }

    /** One permission at a time, each asked once per app start: notifications, no battery limits, full-screen alerts. */
    private void askNextPermission() {
        if (Build.VERSION.SDK_INT >= 33 && !askedNotify && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            askedNotify = true;
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);
            return;
        }
        PowerManager pm = getSystemService(PowerManager.class);
        if (!askedBattery && !pm.isIgnoringBatteryOptimizations(getPackageName())) {
            askedBattery = true;
            try { startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName()))); } catch (Exception ignored) {}
            return;
        }
        if (Build.VERSION.SDK_INT >= 34 && !askedFullScreen && !getSystemService(NotificationManager.class).canUseFullScreenIntent()) {
            askedFullScreen = true;
            try { startActivity(new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:" + getPackageName()))); } catch (Exception ignored) {}
        }
    }

    @Override public void onRequestPermissionsResult(int code, String[] p, int[] r) { askNextPermission(); }
}
