package com.alisfreshmeats.staff;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Starts listening for orders again after the phone restarts or the app is updated. */
public class BootReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent i) {
        if (AlertService.token(c) != null) AlertService.start(c);
    }
}
