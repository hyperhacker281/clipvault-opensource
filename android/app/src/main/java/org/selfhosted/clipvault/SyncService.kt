package org.selfhosted.clipvault

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.BroadcastReceiver
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.SystemClock
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URLEncoder
import java.util.concurrent.Executors

/**
 * Keeps a live connection to Clipvault (Server-Sent Events). Text copied on another device is put on
 * this phone's clipboard (Android allows writing in the background; only reading needs the app in
 * front, which ClipSendActivity handles). Also runs uploads started from the Share sheet.
 */
class SyncService : Service() {
    companion object {
        const val ACTION_UPLOAD = "org.selfhosted.clipvault.UPLOAD"
        const val ACTION_RESTART = "org.selfhosted.clipvault.RESTART"
        /** Sent when Clipvault comes to the front: (re)start the automatic-send watcher from the foreground. */
        const val ACTION_WATCH = "org.selfhosted.clipvault.WATCH"
        const val ACTION_WATCH_RESTART = "org.selfhosted.clipvault.WATCH_RESTART"
        /** Sent just after Clipvault leaves the screen: prove the watcher really sees clipboard refusals. */
        const val ACTION_SELFCHECK = "org.selfhosted.clipvault.SELFCHECK"
        /** Notification buttons: move a received file to the owner's folder / download a file that waited. */
        const val ACTION_MOVE = "org.selfhosted.clipvault.MOVE"
        const val ACTION_FETCH = "org.selfhosted.clipvault.FETCH"
        const val EXTRA_URIS = "uris"
        private const val CH_SYNC = "sync"
        private const val CH_UPLOAD = "upload"
        private const val CH_AI = "ai-requests"
        private const val ID_AI = 3
        private const val ID_WATCH = 4
        private const val CH_WATCH = "auto-send"
        private const val ID_SYNC = 1
        private const val ID_UPLOAD = 2

        /** Shown in Settings so the owner can see whether the live link is up. */
        @Volatile var lastStatus: String = "Not started"

        fun start(ctx: Context, action: String? = null) {
            val i = Intent(ctx, SyncService::class.java).setAction(action)
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i) else ctx.startService(i)
        }
    }

    private val main = Handler(Looper.getMainLooper())
    private lateinit var watcher: ClipWatcher
    private val uploads = Executors.newSingleThreadExecutor()
    private val receives = Executors.newFixedThreadPool(2)   // incoming photos/files
    @Volatile private var running = true
    @Volatile private var conn: HttpURLConnection? = null
    private var loop: Thread? = null
    private var status = "Connecting…"
    private val wakeLock = Object()      // the reconnect wait sleeps on this; network changes wake it early
    @Volatile private var wakeEarly = false
    private var netCallback: ConnectivityManager.NetworkCallback? = null
    private val screenOn = object : BroadcastReceiver() {
        override fun onReceive(c: Context, i: Intent) {
            reconnectNow()
            // after unlocking: is automatic sending still getting the system's messages?
            if (i.action == Intent.ACTION_USER_PRESENT) watcher.selfCheck()
        }
    }
    private val periodicCheck = object : Runnable {
        override fun run() { watcher.selfCheck(); sweepReceived(); main.postDelayed(this, 15 * 60_000L) }
    }
    /** Received files whose clip expired go (the clip-deleted event usually removes them first). */
    private fun sweepReceived() {
        try { receives.execute { try { Received.sweep(this) } catch (e: Exception) { android.util.Log.w("Clipvault", "sweep", e) } } } catch (_: Exception) {}
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CH_SYNC, "Live sync", NotificationManager.IMPORTANCE_LOW).apply {
            description = "Shown while Clipvault keeps your clipboard in sync"; setShowBadge(false)
        })
        nm.createNotificationChannel(NotificationChannel(CH_UPLOAD, "Uploads", NotificationManager.IMPORTANCE_LOW))
        nm.createNotificationChannel(NotificationChannel(CH_AI, "AI access requests", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "When an AI asks to use vault keys, so you can approve or deny it"
        })
        goForeground()
        // Reconnect at once when Wi-Fi/mobile data/Tailscale changes or the screen comes on,
        // instead of waiting for the old connection to time out.
        val cm = getSystemService(ConnectivityManager::class.java)
        netCallback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) = reconnectNow()
            override fun onLost(network: Network) = reconnectNow()
            override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
                if (caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) && conn == null) reconnectNow()
            }
        }
        try { cm.registerDefaultNetworkCallback(netCallback!!) } catch (_: Exception) {}
        registerReceiver(screenOn, IntentFilter(Intent.ACTION_SCREEN_ON).apply { addAction(Intent.ACTION_USER_PRESENT) })
        watcher = ClipWatcher(this)
        watcher.onBroken = { brokenNotice(true) }
        watcher.onHealthy = { brokenNotice(false) }
        main.postDelayed(periodicCheck, 15 * 60_000L)
        sweepReceived()
    }

    /** Drop the current connection (if any) and try again immediately. */
    private fun reconnectNow() {
        conn?.disconnect()
        synchronized(wakeLock) { wakeEarly = true; wakeLock.notifyAll() }
    }

    // Swiping Clipvault away from Recents can stop the service on some phones: come straight back.
    override fun onTaskRemoved(rootIntent: Intent?) {
        if (Prefs.background(this)) {
            val pi = PendingIntent.getForegroundService(this, 20, Intent(this, SyncService::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            getSystemService(AlarmManager::class.java).set(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + 1500, pi)
        }
        super.onTaskRemoved(rootIntent)
    }

    private fun goForeground() {
        val n = syncNotification()
        if (Build.VERSION.SDK_INT >= 34) startForeground(ID_SYNC, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        else startForeground(ID_SYNC, n)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        goForeground()
        when (intent?.action) {
            ACTION_UPLOAD -> {
                val uris = mutableListOf<Uri>()
                intent.clipData?.let { cd -> for (i in 0 until cd.itemCount) cd.getItemAt(i).uri?.let { uris.add(it) } }
                if (uris.isEmpty()) {
                    @Suppress("DEPRECATION")
                    val extra = intent.getParcelableArrayListExtra<Uri>(EXTRA_URIS)
                    extra?.let { uris.addAll(it) }
                }
                if (uris.isNotEmpty()) uploads.execute { runUpload(uris) }
            }
            ACTION_RESTART -> { conn?.disconnect() }
            ACTION_MOVE -> intent.getStringExtra("entry")?.let { id ->
                receives.execute {
                    val ok = try { Received.move(this, id) } catch (e: Exception) { false }
                    Received.cancelNotice(this, id)
                    main.post { android.widget.Toast.makeText(this, if (ok) "Moved to ${Received.folderLabel(this)}" else "Could not move it", android.widget.Toast.LENGTH_SHORT).show() }
                }
            }
            ACTION_FETCH -> intent.getStringExtra("clip")?.let { id -> receives.execute { Receiver.fetchNow(this, id) { setStatus(it) } } }
        }
        val act = intent?.action
        if (Prefs.background(this)) watcher.ensure(force = act == ACTION_WATCH_RESTART) else watcher.stop()
        if (act == ACTION_SELFCHECK) watcher.selfCheck()
        if (Prefs.background(this) && loop?.isAlive != true) {
            running = true
            loop = Thread({ listen() }, "clipvault-sse").also { it.start() }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        lastStatus = "Stopped"
        watcher.stop()
        main.removeCallbacks(periodicCheck)
        try { netCallback?.let { getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(it) } } catch (_: Exception) {}
        try { unregisterReceiver(screenOn) } catch (_: Exception) {}
        synchronized(wakeLock) { wakeLock.notifyAll() }
        conn?.disconnect()
        uploads.shutdownNow()
        receives.shutdownNow()
        super.onDestroy()
    }

    /** Android can end the one-time log access (e.g. when the phone locks): say so, one tap fixes it. */
    private fun brokenNotice(show: Boolean) {
        val nm = getSystemService(NotificationManager::class.java)
        if (!show || !ClipWatcher.granted(this)) { nm.cancel(ID_WATCH); return }
        nm.createNotificationChannel(NotificationChannel(CH_WATCH, "Automatic sending", NotificationManager.IMPORTANCE_DEFAULT).apply {
            description = "When automatic sending of what you copy needs one tap to continue"
        })
        val open = PendingIntent.getActivity(this, 40, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        nm.notify(ID_WATCH, Notification.Builder(this, CH_WATCH).setSmallIcon(R.drawable.ic_notif)
            .setContentTitle("Automatic sending paused")
            .setContentText("Tap to turn it back on, then choose “Allow one-time access”.")
            .setStyle(Notification.BigTextStyle().bigText("Android ended Clipvault's access to device logs, so what you copy is not sent by itself. Tap to turn it back on, then choose “Allow one-time access”."))
            .setContentIntent(open).setAutoCancel(true).build())
    }

    override fun dump(fd: java.io.FileDescriptor?, writer: java.io.PrintWriter, args: Array<out String>?) {
        writer.println("Clipvault " + BuildConfigLite.versionName(this) + " · " + lastStatus)
        writer.println("auto-send: " + ClipWatcher.diag(this))
        writer.println("auto-send text: " + ClipWatcher.status(this).optString("text"))
    }

    // ---------- notifications ----------
    private fun pi(cls: Class<*>, req: Int) = PendingIntent.getActivity(
        this, req, Intent(this, cls).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    private fun syncNotification(): Notification =
        Notification.Builder(this, CH_SYNC)
            .setSmallIcon(R.drawable.ic_notif)
            .setContentTitle("Clipvault")
            .setContentText(status)
            .setOngoing(true)
            .setContentIntent(pi(MainActivity::class.java, 1))
            .addAction(Notification.Action.Builder(null, "Send clipboard", pi(ClipSendActivity::class.java, 2)).build())
            .addAction(Notification.Action.Builder(null, "Settings", pi(SettingsActivity::class.java, 3)).build())
            .build()

    private fun setStatus(s: String) {
        status = s
        lastStatus = s
        main.post { getSystemService(NotificationManager::class.java).notify(ID_SYNC, syncNotification()) }
    }

    // ---------- live connection ----------
    private fun listen() {
        var backoff = 2000L
        while (running && Prefs.background(this)) {
            try {
                val dev = URLEncoder.encode(Prefs.device(this), "UTF-8")
                val c = Api.open(this, "/api/events?device=$dev")
                c.readTimeout = 70_000 // server pings every 25 s
                c.setRequestProperty("Accept", "text/event-stream")
                conn = c
                if (c.responseCode != 200) throw ApiException(c.responseCode, "Server said ${c.responseCode}")
                setStatus("Live since ${clock()} · receiving as ${Prefs.device(this)}")
                backoff = 2000L
                Thread { catchUp() }.start()
                BufferedReader(InputStreamReader(c.inputStream, Charsets.UTF_8)).use { r ->
                    var event = ""
                    val data = StringBuilder()
                    while (running) {
                        val line = r.readLine() ?: break
                        when {
                            line.isEmpty() -> { if (event.isNotEmpty()) onEvent(event, data.toString()); event = ""; data.setLength(0) }
                            line.startsWith("event:") -> event = line.substring(6).trim()
                            line.startsWith("data:") -> data.append(line.substring(5).trim())
                        }
                    }
                }
            } catch (e: Exception) {
                if (!running) break
                setStatus("Offline since ${clock()} · retrying (is Tailscale on?)")
            } finally {
                conn?.disconnect(); conn = null
            }
            if (!running) break
            synchronized(wakeLock) {
                if (!wakeEarly) try { wakeLock.wait(backoff) } catch (_: InterruptedException) {}
                if (wakeEarly) backoff = 1000L
                wakeEarly = false
            }
            backoff = minOf(backoff * 2, 15_000L)
        }
    }

    private fun clock() = java.text.SimpleDateFormat("HH:mm", java.util.Locale.getDefault()).format(java.util.Date())

    /** After (re)connecting: if a text arrived from another device while we were offline, copy the newest one. */
    private fun catchUp() {
        try {
            val c = Api.open(this, "/api/clips/latest")
            if (c.responseCode != 200) { c.disconnect(); return }
            val clip = JSONObject(c.inputStream.use { it.readBytes().toString(Charsets.UTF_8) }); c.disconnect()
            val id = clip.optString("id")
            if (id.isEmpty() || id == Prefs.lastApplied(this)) return
            val fresh = System.currentTimeMillis() - clip.optLong("created_at") < 15 * 60_000L
            if (!fresh) { Prefs.setLastApplied(this, id); return }
            onEvent("clip", clip.toString())
        } catch (_: Exception) {}
    }

    private fun onEvent(event: String, data: String) {
        if (event == "broker") { onBrokerEvent(data); return }
        if (event == "secret") { onSecret(data); return }
        if (event == "clip-deleted") {
            val id = try { JSONObject(data).optString("id") } catch (e: Exception) { "" }
            if (id.isNotEmpty()) receives.execute { Received.dropClip(this, id); Receiver.forget(this, id) }
            return
        }
        if (event != "clip") return
        val c = try { JSONObject(data) } catch (e: Exception) { return }
        val id = c.optString("id")
        if (id.isNotEmpty() && id == Prefs.lastApplied(this)) return
        if (id.isNotEmpty()) Prefs.setLastApplied(this, id)
        val from = c.optString("device")
        if (from == Prefs.device(this)) return
        val target = if (c.isNull("target")) "" else c.optString("target")   // optString would turn null into "null"
        if (target.isNotEmpty() && target != Prefs.device(this)) return   // sent to another device only
        val kind = c.optString("kind")
        if (!Prefs.autoCopy(this)) { setStatus("New ${if (kind == "text") "text" else "item"} from $from"); return }
        if (kind != "text") {
            // photos to the clipboard, other files to Received (off the live-connection thread)
            receives.execute { Receiver.handle(this, c, { setStatus(it) }) }
            return
        }
        val text = if (c.optBoolean("truncated")) try { Api.fetchText(this, c.getString("id")) } catch (e: Exception) { return } else c.optString("text")
        if (text.isEmpty()) return
        Prefs.lastReceived = text
        Prefs.markSeen(this, text)
        main.post {
            ClipWatcher.lastWrite = SystemClock.elapsedRealtime()
            getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Clipvault", text))
        }
        val preview = text.replace(Regex("\\s+"), " ").take(60)
        setStatus("On your clipboard from $from: $preview")
    }

    // ---------- passwords copied on other devices ----------
    /**
     * A password copied on another device (its Clipvault vault or a password manager): straight onto the
     * clipboard, marked sensitive (Android hides it from previews and the keyboard's clipboard history), and
     * cleared again after `clear` seconds unless something else was copied since. Never stored anywhere.
     */
    private fun onSecret(data: String) {
        val j = try { JSONObject(data) } catch (e: Exception) { return }
        val from = j.optString("from")
        val text = j.optString("text")
        if (from == Prefs.device(this) || text.isEmpty() || !Prefs.autoCopy(this)) return
        val clear = j.optInt("clear", 0)
        Prefs.lastReceived = text
        Prefs.markSeen(this, text)
        main.post {
            val cm = getSystemService(ClipboardManager::class.java)
            val cd = ClipData.newPlainText("Clipvault password", text)
            cd.description.extras = android.os.PersistableBundle().apply { putBoolean("android.content.extra.IS_SENSITIVE", true) }
            ClipWatcher.lastWrite = SystemClock.elapsedRealtime()
            val setAt = ClipWatcher.lastWrite
            cm.setPrimaryClip(cd)
            android.widget.Toast.makeText(this, "Password from $from copied" + if (clear > 0) " · clears in $clear s" else "", android.widget.Toast.LENGTH_SHORT).show()
            if (clear > 0) main.postDelayed({
                if (ClipWatcher.lastCopyAt > setAt + 3000) return@postDelayed      // you copied something else since
                ClipWatcher.lastWrite = SystemClock.elapsedRealtime()
                try { if (Build.VERSION.SDK_INT >= 28) cm.clearPrimaryClip() else cm.setPrimaryClip(ClipData.newPlainText("", "")) } catch (_: Exception) {}
            }, clear * 1000L)
        }
        setStatus("Password from $from on your clipboard")
    }

    // ---------- AI access requests (secret broker) ----------
    private fun onBrokerEvent(data: String) {
        val ev = try { JSONObject(data) } catch (e: Exception) { return }
        val nm = getSystemService(NotificationManager::class.java)
        when (ev.optString("type")) {
            "request" -> {
                val keys = ev.optJSONArray("keys")
                val n = keys?.length() ?: 0
                val names = (0 until n).joinToString(", ") { keys!!.optString(it) }
                val open = PendingIntent.getActivity(this, 30,
                    Intent(this, MainActivity::class.java).putExtra("openVault", true)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
                    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
                val who = ev.optString("requester", "AI").ifEmpty { "AI" }
                val reason = ev.optString("reason")
                val text = "$who wants $n key${if (n == 1) "" else "s"}: $names" + (if (reason.isNotEmpty()) "\nReason: $reason" else "")
                nm.notify(ID_AI, Notification.Builder(this, CH_AI)
                    .setSmallIcon(R.drawable.ic_notif)
                    .setContentTitle("AI access request")
                    .setContentText("$who wants $n vault key${if (n == 1) "" else "s"} · tap to review")
                    .setStyle(Notification.BigTextStyle().bigText(text + "\nTap to approve or deny in Clipvault."))
                    .setContentIntent(open).setAutoCancel(true).setCategory(Notification.CATEGORY_MESSAGE)
                    .build())
            }
            "session" -> if (ev.optString("status") != "pending") nm.cancel(ID_AI)
        }
    }

    // ---------- uploads from the Share sheet ----------
    private fun runUpload(uris: List<Uri>) {
        val nm = getSystemService(NotificationManager::class.java)
        fun show(text: String, done: Long, total: Long, ongoing: Boolean) {
            val b = Notification.Builder(this, CH_UPLOAD).setSmallIcon(R.drawable.ic_notif)
                .setContentTitle("Clipvault").setContentText(text).setOngoing(ongoing).setOnlyAlertOnce(true)
            if (ongoing) b.setProgress(100, if (total > 0) (done * 100 / total).toInt() else 0, total <= 0)
            nm.notify(ID_UPLOAD, b.build())
        }
        try {
            val items = uris.map { Api.describe(this, it) }
            val label = if (items.size == 1) items[0].name else "${items.size} files"
            show("Sending $label…", 0, 1, true)
            var last = 0L
            Api.upload(this, items) { done, total ->
                val now = System.currentTimeMillis()
                if (now - last > 500) { last = now; show("Sending $label…", done, total, true) }
            }
            show("Sent $label to your devices", 1, 1, false)
        } catch (e: Exception) {
            show("Could not send: ${e.message ?: e.javaClass.simpleName}", 0, 0, false)
        }
        if (!Prefs.background(this)) main.post { stopSelf() }
    }
}
