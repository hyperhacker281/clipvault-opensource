package org.selfhosted.clipvault

import android.Manifest
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Automatic sending without opening the app (the KDE Connect trick). Android 10+ never lets a background
 * app read the clipboard, but when the clipboard changes it logs "Denied/Denying clipboard access to <our app>"
 * for our (empty) change listener. With READ_LOGS granted once over USB, we watch for that line and open
 * the invisible ClipSendActivity, which is allowed to read because it is in front for a moment.
 * Opening it from the background also needs "display over other apps" (granted by the same setup).
 *
 * Android 13+ also asks "Allow access to all device logs?" with only a one-time choice: it covers one
 * running log reader. So exactly one reader is started per app run, only while Clipvault is on screen
 * (asking from the background is refused silently), and it is never restarted unless the owner asks.
 * A self-check after leaving the app proves it really works.
 */
class ClipWatcher(private val ctx: Context) {
    companion object {
        fun granted(ctx: Context) = ctx.checkSelfPermission(Manifest.permission.READ_LOGS) == PackageManager.PERMISSION_GRANTED
        fun canPopUp(ctx: Context) = Settings.canDrawOverlays(ctx)

        /** When this app last wrote the clipboard itself, so a received clip doesn't trigger a send. */
        @Volatile var lastWrite = 0L
        /** When the watcher last saw the clipboard change (elapsedRealtime), so a relayed password is only cleared if nothing else was copied. */
        @Volatile var lastCopyAt = 0L
        @Volatile private var alive = false
        @Volatile private var startedAt = 0L
        @Volatile private var checkedOk = 0L     // wall clock of the last passed self-check (this reader)
        @Volatile private var checkFailed = false
        @Volatile private var lastNoticed = 0L   // wall clock of the last copy noticed
        @Volatile private var lastLine = 0L      // wall clock of the last log line the reader got
        @Volatile private var checks = 0; @Volatile private var fails = 0

        /** For `adb shell dumpsys activity service org.selfhosted.clipvault/.SyncService`. */
        fun diag(ctx: Context): String = "status=" + status(ctx).optString("code") + " alive=$alive started=${hhmm(startedAt)} checkedOk=${if (checkedOk > 0) hhmm(checkedOk) else "-"}" +
            " checkFailed=$checkFailed checks=$checks fails=$fails lastLine=${if (lastLine > 0) hhmm(lastLine) else "-"} lastSent=${if (lastNoticed > 0) hhmm(lastNoticed) else "-"}"

        private fun hhmm(t: Long) = SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(t))

        /** For the settings screens: code (on/checking/stopped/denied/overlay/setup) plus a plain sentence. */
        fun status(ctx: Context): JSONObject {
            val (code, text) = when {
                !granted(ctx) -> "setup" to "Off. Needs the one-time setup from a computer (clipvault-phone-setup.cmd)."
                !canPopUp(ctx) -> "overlay" to "Almost: turn on “Display over other apps” for Clipvault."
                !alive -> "stopped" to "Not running. Tap “Restart automatic sending”, then “Allow one-time access” when Android asks about device logs."
                checkFailed -> "denied" to "Not working: Android did not give access to device logs. Tap “Restart automatic sending” and choose “Allow one-time access”."
                checkedOk > startedAt -> "on" to ("On. Checked at ${hhmm(checkedOk)}" +
                        (if (lastNoticed > 0) ", last copy sent at ${hhmm(lastNoticed)}." else ". Copy something in any app to try it."))
                else -> "checking" to "Started. It checks itself the next time you leave Clipvault (go Home, then come back)."
            }
            return JSONObject().put("code", code).put("text", text)
        }
    }

    private val cm = ctx.getSystemService(ClipboardManager::class.java)
    private val main = Handler(Looper.getMainLooper())
    // Never called for a background app; registering it is what makes Android log the line we watch for.
    private val listener = ClipboardManager.OnPrimaryClipChangedListener { }
    @Volatile private var proc: Process? = null
    @Volatile private var thread: Thread? = null
    private var lastFire = 0L
    @Volatile private var checking = false
    @Volatile private var stopping = false
    /** Called (main thread) when the reader stops seeing the system's messages, and when it works again. */
    var onBroken: (() -> Unit)? = null
    var onHealthy: (() -> Unit)? = null

    /** Start watching (main thread): once per app run, and only while Clipvault is on screen. */
    fun ensure(force: Boolean = false) {
        if (!granted(ctx)) return
        if (thread?.isAlive == true && !force && !checkFailed) return   // a reader Android cut off is restarted
        if (!MainActivity.inFront) return  // asked from the background, Android refuses; wait for the next open
        stop()
        stopping = false
        checkFailed = false
        try { cm.addPrimaryClipChangedListener(listener) } catch (_: Exception) {}
        thread = Thread({ watch() }, "clipvault-clipwatch").also { it.start() }
    }

    fun stop() {
        try { cm.removePrimaryClipChangedListener(listener) } catch (_: Exception) {}
        stopping = true
        proc?.destroy(); proc = null
    }

    /**
     * Called a moment after Clipvault leaves the screen: read the clipboard from the background on purpose.
     * Android refuses and logs the refusal; if our reader sees it, automatic sending works.
     */
    fun selfCheck() {
        if (!granted(ctx) || thread?.isAlive != true) return
        main.postDelayed({
            if (MainActivity.inFront || checking) return@postDelayed   // in front Android allows reading, so no refusal to see
            checking = true; checks++
            try { cm.primaryClip } catch (_: Exception) {}
            main.postDelayed({ if (checking) { checking = false; checkFailed = true; fails++; onBroken?.invoke() } }, 4000)
        }, 1500)
    }

    private fun watch() {
        val since = SimpleDateFormat("MM-dd HH:mm:ss.SSS", Locale.US).format(Date())
        try {
            // battery: only the system log (where system_server writes the refusals), not the ~3x busier main log
            val p = Runtime.getRuntime().exec(arrayOf("logcat", "-b", "system", "-T", since, "ClipboardService:E", "*:S"))
            proc = p
            alive = true
            startedAt = System.currentTimeMillis()
            p.inputStream.bufferedReader().useLines { lines ->
                // "Denied clipboard access to" (Android 10-15) or "Denying clipboard access to" (Android 16)
                lines.forEach { l -> lastLine = System.currentTimeMillis(); if (l.contains("clipboard access to " + ctx.packageName)) onDenied() }
            }
        } catch (_: Exception) {}
        if (Thread.currentThread() === thread) {   // a restart's old reader must not flip the new one off
            alive = false
            if (!stopping) main.post { onBroken?.invoke() }
        }
    }

    private fun onDenied() {
        if (checking) { checking = false; checkFailed = false; checkedOk = System.currentTimeMillis(); main.post { onHealthy?.invoke() }; return }
        checkFailed = false
        if (checkedOk <= startedAt) checkedOk = System.currentTimeMillis() // a real copy proves it too
        val t = SystemClock.elapsedRealtime()
        if (t - lastWrite >= 3000) lastCopyAt = t
        if (t - lastWrite < 3000 || t - lastFire < 1000) return
        lastFire = t
        lastNoticed = System.currentTimeMillis()
        try {
            ctx.startActivity(Intent(ctx, ClipSendActivity::class.java).putExtra(ClipSendActivity.EXTRA_AUTO, true)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION))
        } catch (_: Exception) {}
    }
}
