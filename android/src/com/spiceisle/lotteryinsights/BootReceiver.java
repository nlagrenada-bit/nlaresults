package com.spiceisle.lotteryinsights;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Puts the background check back after a restart or an app update. */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (Alerts.enabled(context)) Alerts.schedule(context);
    }
}
