package com.alisfreshmeats.staff;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.graphics.drawable.Icon;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Runs while a staff member is logged in. Every 15 seconds it asks the shop server whether anything changed
 * (one tiny request). When there is a paid order nobody has opened yet, it rings the phone's alarm sound at full
 * alarm volume, vibrates and shows a full-screen "NEW ORDER / ACCEPT" page, over and over, until someone taps
 * ACCEPT here or opens the order on any other screen.
 */
public class AlertService extends Service {
    static final String SITE = "https://order.alisfreshmeats.com";
    static final String ACTION_ACCEPT = "com.alisfreshmeats.staff.ACCEPT";
    private static final String CH_RUN = "running", CH_RING = "new-orders";
    private static final int ID_RUN = 1, ID_RING = 2, ID_LOGIN = 3;
    private static final long POLL_MS = 15_000, POLL_RINGING_MS = 5_000, MAX_AGE_MS = 12 * 3600_000L;

    /** What the ACCEPT screen shows; null when nothing is ringing. */
    static volatile String ringTitle, ringText;
    static volatile boolean running;

    private Handler h;
    private HandlerThread thread;
    private PowerManager.WakeLock wake;
    private MediaPlayer player;
    private Vibrator vibrator;
    private int savedVolume = -1;
    private String ver = "";
    private List<JSONObject> ringing = new ArrayList<>();

    // ---- start / stop from the app ----
    static void start(Context c) {
        Intent i = new Intent(c, AlertService.class);
        if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i); else c.startService(i);
    }
    static void stop(Context c) { c.stopService(new Intent(c, AlertService.class)); }

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences("ali", MODE_PRIVATE); }
    static String token(Context c) { return prefs(c).getString("token", null); }

    @Override public IBinder onBind(Intent i) { return null; }

    @Override public void onCreate() {
        super.onCreate();
        running = true;
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel run = new NotificationChannel(CH_RUN, "Waiting for orders", NotificationManager.IMPORTANCE_LOW);
            run.setShowBadge(false);
            NotificationChannel ring = new NotificationChannel(CH_RING, "New orders (rings until accepted)", NotificationManager.IMPORTANCE_HIGH);
            ring.setSound(null, null); // the service plays the alarm itself, in a loop
            ring.enableVibration(false);
            ring.setBypassDnd(true);
            ring.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            nm.createNotificationChannel(run);
            nm.createNotificationChannel(ring);
        }
        Notification n = builder(CH_RUN).setContentTitle("Ali's Orders is on")
                .setContentText("It rings here when a paid order comes in.")
                .setContentIntent(openApp(null)).setOngoing(true).build();
        if (Build.VERSION.SDK_INT >= 34) startForeground(ID_RUN, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(ID_RUN, n);

        // keep the phone able to check for orders while the screen is off
        wake = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "AliOrders:check");
        wake.acquire();
        vibrator = (Vibrator) getSystemService(VIBRATOR_SERVICE);
        thread = new HandlerThread("orders");
        thread.start();
        h = new Handler(thread.getLooper());
        h.post(poll);
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_ACCEPT.equals(intent.getAction())) h.post(this::accept);
        return START_STICKY;
    }

    @Override public void onDestroy() {
        h.removeCallbacksAndMessages(null);
        thread.quitSafely();
        stopRinging();
        if (wake.isHeld()) wake.release();
        running = false;
        super.onDestroy();
    }

    private final Runnable poll = new Runnable() {
        @Override public void run() {
            try { check(); } catch (Exception e) { Log.w("AliOrders", "check failed: " + e); }
            h.postDelayed(this, ringing.isEmpty() ? POLL_MS : POLL_RINGING_MS);
        }
    };

    // ---- talking to the shop server (the same API as the dashboard) ----
    private JSONObject post(String token, JSONObject body) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(SITE + "/api/admin").openConnection();
        c.setConnectTimeout(15_000);
        c.setReadTimeout(20_000);
        c.setRequestMethod("POST");
        c.setDoOutput(true);
        c.setRequestProperty("Content-Type", "application/json");
        c.setRequestProperty("Authorization", "Bearer " + token);
        try (OutputStream out = c.getOutputStream()) { out.write(body.toString().getBytes(StandardCharsets.UTF_8)); }
        int code = c.getResponseCode();
        if (code == 401) throw new LoggedOut();
        InputStream in = code < 400 ? c.getInputStream() : c.getErrorStream();
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        if (in != null) { byte[] b = new byte[8192]; for (int n; (n = in.read(b)) > 0; ) buf.write(b, 0, n); in.close(); }
        c.disconnect();
        if (code >= 400) throw new Exception("HTTP " + code);
        return new JSONObject(buf.toString("UTF-8"));
    }
    private static class LoggedOut extends Exception {}

    private void check() throws Exception {
        String token = token(this);
        if (token == null) { stopSelf(); return; }
        JSONObject d;
        try {
            JSONObject body = new JSONObject().put("action", "home");
            if (!ver.isEmpty()) body.put("since", ver);
            d = post(token, body);
        } catch (LoggedOut e) { loggedOut(); return; }
        if (d.optBoolean("unchanged")) return;
        ver = d.optString("ver", "");
        JSONArray orders = d.optJSONArray("orders");
        List<JSONObject> list = new ArrayList<>();
        long now = System.currentTimeMillis();
        for (int i = 0; orders != null && i < orders.length(); i++) {
            JSONObject o = orders.getJSONObject(i);
            long paidAt = o.optLong("paidAt", 0) > 0 ? o.optLong("paidAt") : o.optLong("createdAt");
            if (o.optBoolean("paid") && !o.optBoolean("seen") && o.optLong("cancelledAt", 0) == 0
                    && !"done".equals(o.optString("board")) && now - paidAt < MAX_AGE_MS) list.add(o);
        }
        ringing = list;
        if (list.isEmpty()) stopRinging(); else startRinging(list);
    }

    /** ACCEPT: tell the server these orders were seen (that stops ringing on every phone), then open the order. */
    private void accept() {
        List<JSONObject> list = ringing;
        ringing = new ArrayList<>();
        stopRinging();
        String token = token(this);
        String first = list.isEmpty() ? null : list.get(0).optString("id");
        for (JSONObject o : list) {
            try { post(token, new JSONObject().put("action", "order.get").put("id", o.optString("id"))); }
            catch (Exception e) { Log.w("AliOrders", "accept failed: " + e); } // not recorded: it rings again on the next check
        }
        startActivity(new Intent(this, MainActivity.class).putExtra("order", first).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        ver = ""; // load the board again straight away
        h.removeCallbacks(poll);
        h.postDelayed(poll, 2_000);
    }

    private void loggedOut() {
        // the dashboard page keeps an old login after it expires: remember it, so the app doesn't pick it up again
        prefs(this).edit().putString("rejected", token(this)).remove("token").apply();
        stopRinging();
        getSystemService(NotificationManager.class).notify(ID_LOGIN, builder(CH_RING)
                .setContentTitle("Ali's Orders: please log in again")
                .setContentText("New orders will not ring until you log in.")
                .setContentIntent(openApp(null)).setAutoCancel(true).build());
        stopSelf();
    }

    // ---- ringing ----
    private void startRinging(List<JSONObject> list) {
        JSONObject o = list.get(0);
        String how = "pickup".equals(o.optString("fulfilment")) ? "Self pickup" : "Delivery";
        ringTitle = list.size() == 1 ? "NEW ORDER " + o.optString("no") : list.size() + " NEW ORDERS";
        ringText = String.format(Locale.US, "%s · RM%.2f · %s\n%s", o.optString("no"), o.optLong("totalSen") / 100.0, how, o.optString("items"))
                + (list.size() > 1 ? "\n+ " + (list.size() - 1) + " more" : "");

        Intent full = new Intent(this, RingActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        PendingIntent fullPi = PendingIntent.getActivity(this, 1, full, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        PendingIntent acceptPi = PendingIntent.getService(this, 2, new Intent(this, AlertService.class).setAction(ACTION_ACCEPT),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification n = builder(CH_RING).setContentTitle(ringTitle).setContentText(ringText)
                .setStyle(new Notification.BigTextStyle().bigText(ringText))
                .setCategory(Notification.CATEGORY_ALARM).setPriority(Notification.PRIORITY_MAX)
                .setVisibility(Notification.VISIBILITY_PUBLIC).setOngoing(true)
                .setFullScreenIntent(fullPi, true).setContentIntent(fullPi)
                .addAction(new Notification.Action.Builder((Icon) null, "ACCEPT", acceptPi).build())
                .build();
        n.flags |= Notification.FLAG_INSISTENT;
        getSystemService(NotificationManager.class).notify(ID_RING, n);
        RingActivity.refresh();
        if (player != null) return; // already ringing

        AudioManager am = getSystemService(AudioManager.class);
        savedVolume = am.getStreamVolume(AudioManager.STREAM_ALARM);
        try { am.setStreamVolume(AudioManager.STREAM_ALARM, am.getStreamMaxVolume(AudioManager.STREAM_ALARM), 0); } catch (Exception ignored) {}
        player = new MediaPlayer();
        try {
            player.setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
            player.setDataSource(this, tone());
            player.setLooping(true);
            player.prepare();
            player.start();
        } catch (Exception e) { Log.w("AliOrders", "no alarm sound: " + e); }
        long[] pattern = {0, 900, 500};
        if (Build.VERSION.SDK_INT >= 26) vibrator.vibrate(VibrationEffect.createWaveform(pattern, 0));
        else vibrator.vibrate(pattern, 0);
    }

    private Uri tone() {
        for (int type : new int[]{RingtoneManager.TYPE_ALARM, RingtoneManager.TYPE_RINGTONE, RingtoneManager.TYPE_NOTIFICATION}) {
            Uri u = RingtoneManager.getActualDefaultRingtoneUri(this, type);
            if (u != null) return u;
        }
        return RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
    }

    private void stopRinging() {
        ringTitle = null; ringText = null;
        if (player != null) { try { player.stop(); } catch (Exception ignored) {} player.release(); player = null; }
        if (vibrator != null) vibrator.cancel();
        if (savedVolume >= 0) {
            try { getSystemService(AudioManager.class).setStreamVolume(AudioManager.STREAM_ALARM, savedVolume, 0); } catch (Exception ignored) {}
            savedVolume = -1;
        }
        getSystemService(NotificationManager.class).cancel(ID_RING);
        RingActivity.close();
    }

    // ---- helpers ----
    @SuppressWarnings("deprecation")
    private Notification.Builder builder(String channel) {
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, channel) : new Notification.Builder(this);
        return b.setSmallIcon(R.drawable.ic_notify);
    }
    private PendingIntent openApp(String orderId) {
        Intent i = new Intent(this, MainActivity.class).putExtra("order", orderId).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return PendingIntent.getActivity(this, 3, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }
}
