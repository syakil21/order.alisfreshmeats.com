package com.alisfreshmeats.staff;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

/** The big red "NEW ORDER / ACCEPT" page. It shows over the lock screen and keeps the screen on while ringing. */
public class RingActivity extends Activity {
    private static volatile RingActivity current;
    private TextView title, text;

    @SuppressWarnings("deprecation")
    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        if (Build.VERSION.SDK_INT >= 27) { setShowWhenLocked(true); setTurnScreenOn(true); }
        else getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setBackgroundColor(Color.rgb(179, 38, 30));
        int pad = dp(24);
        box.setPadding(pad, pad, pad, pad);

        title = new TextView(this);
        title.setTextColor(Color.WHITE); title.setTextSize(34); title.setGravity(Gravity.CENTER);
        text = new TextView(this);
        text.setTextColor(Color.WHITE); text.setTextSize(20); text.setGravity(Gravity.CENTER);
        text.setPadding(0, dp(16), 0, dp(40));

        Button accept = new Button(this);
        accept.setText("ACCEPT");
        accept.setTextSize(30);
        accept.setTextColor(Color.rgb(179, 38, 30));
        accept.setBackgroundColor(Color.WHITE);
        accept.setOnClickListener(v -> {
            startService(new Intent(this, AlertService.class).setAction(AlertService.ACTION_ACCEPT));
            finish();
        });

        box.addView(title);
        box.addView(text);
        box.addView(accept, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(110)));
        setContentView(box);
        current = this;
        show();
    }

    @Override protected void onDestroy() { if (current == this) current = null; super.onDestroy(); }

    private void show() {
        if (AlertService.ringTitle == null) { finish(); return; }
        title.setText(AlertService.ringTitle);
        text.setText(AlertService.ringText);
    }

    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }

    /** Called by the service when the orders that ring change, or when ringing stops. */
    static void refresh() { RingActivity a = current; if (a != null) a.runOnUiThread(a::show); }
    static void close() { RingActivity a = current; if (a != null) a.runOnUiThread(a::finish); }
}
