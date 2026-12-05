package org.selfhosted.clipvault

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Starts the live sync again after a reboot or an app update. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        if (Prefs.background(ctx)) {
            try { SyncService.start(ctx) } catch (_: Exception) { /* the system may refuse; it starts with the app */ }
        }
    }
}
