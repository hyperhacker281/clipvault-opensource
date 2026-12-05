package org.selfhosted.clipvault

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.os.Bundle
import android.widget.Toast

/**
 * Invisible screen opened by the notification button, the Quick Settings tile, the app shortcut or the
 * web page. Android lets only the app in front read the clipboard, and only once its window has focus,
 * so it reads in onWindowFocusChanged, hands the work off and closes at once.
 */
class ClipSendActivity : Activity() {
    companion object {
        /** Opened by ClipWatcher after a copy: send text quietly, skip files, passwords and repeats. */
        const val EXTRA_AUTO = "auto"
    }
    private var done = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Safety net in case focus never arrives (e.g. screen locked)
        window.decorView.postDelayed({ if (!done) finish() }, 4000)
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (!hasFocus || done) return
        done = true
        val clip = getSystemService(ClipboardManager::class.java).primaryClip
        val item = clip?.takeIf { it.itemCount > 0 }?.getItemAt(0)
        val uri = item?.uri
        val text = item?.coerceToText(this)?.toString().orEmpty()
        val sensitive = clip?.description?.extras?.getBoolean("android.content.extra.IS_SENSITIVE") == true
        if (intent.getBooleanExtra(EXTRA_AUTO, false)) { autoSend(sensitive, uri, text); return }
        when {
            sensitive && uri == null && text.isNotBlank() -> { sendPassword(text, true); finish(); overridePendingTransition(0, 0); return }
            uri != null && !text.startsWith("http") -> {
                // a copied image or file: let the service upload it (it keeps running if we close)
                val i = Intent(this, SyncService::class.java).setAction(SyncService.ACTION_UPLOAD)
                    .putParcelableArrayListExtra(SyncService.EXTRA_URIS, arrayListOf(uri))
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                i.clipData = clip
                startForegroundService(i)
                toast("Sending the copied file…")
            }
            text.isBlank() -> toast("The clipboard is empty")
            text == Prefs.lastReceived -> toast("That came from Clipvault already")
            else -> {
                Prefs.markSeen(this, text)
                val app = applicationContext
                Thread {
                    val msg = try {
                        if (Api.sendText(app, text)) "Sent to your devices" else "Not sent: that is a password from the vault"
                    } catch (e: Exception) { "Could not send: ${e.message ?: "no connection (is Tailscale on?)"}" }
                    window.decorView.post { Toast.makeText(app, msg, Toast.LENGTH_SHORT).show() }
                }.start()
            }
        }
        finish()
        overridePendingTransition(0, 0)
    }

    private fun autoSend(sensitive: Boolean, uri: android.net.Uri?, text: String) {
        if (uri != null && !text.startsWith("http")) { autoSendImage(sensitive, uri); return }
        val skip = text.isBlank() || text.length > 2_000_000 || text == Prefs.lastReceived || Prefs.hash(text) == Prefs.lastSeen(this)
        if (!skip && sensitive) {
            // a password manager's copy: never into the history, only live onto the other devices' clipboards
            Prefs.markSeen(this, text)
            if (Prefs.sendSensitive(this)) sendPassword(text, false)
        } else if (!skip) {
            Prefs.markSeen(this, text)
            val app = applicationContext
            Thread {
                val msg = try { if (Api.sendText(app, text)) "Sent to your devices" else null }
                catch (e: Exception) { "Clipvault could not send (is Tailscale on?)" }
                if (msg != null) window.decorView.post { Toast.makeText(app, msg, Toast.LENGTH_SHORT).show() }
            }.start()
        }
        finish()
        overridePendingTransition(0, 0)
    }

    /** A copied photo (up to 25 MB) is sent too; other copied files are left alone. */
    private fun autoSendImage(sensitive: Boolean, uri: android.net.Uri) {
        val ok = !sensitive && uri.authority != ReceivedProvider.AUTHORITY &&
            uri.toString() != Prefs.lastReceivedUri && Prefs.hash(uri.toString()) != Prefs.lastSeen(this)
        val type = try { contentResolver.getType(uri) } catch (e: Exception) { null } ?: ""
        val size = try {
            contentResolver.query(uri, arrayOf(android.provider.OpenableColumns.SIZE), null, null, null)?.use { if (it.moveToFirst()) it.getLong(0) else -1L } ?: -1L
        } catch (e: Exception) { -1L }
        if (ok && type.startsWith("image/") && size in 1..Receiver.AUTO_MAX) {
            Prefs.markSeen(this, uri.toString())
            val i = Intent(this, SyncService::class.java).setAction(SyncService.ACTION_UPLOAD)
                .putParcelableArrayListExtra(SyncService.EXTRA_URIS, arrayListOf(uri))
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            i.clipData = ClipData.newRawUri("image", uri)
            startForegroundService(i)
        }
        finish()
        overridePendingTransition(0, 0)
    }

    /** Relays a password live (cleared after a minute on the other devices); never stored. */
    private fun sendPassword(text: String, tell: Boolean) {
        Prefs.markSeen(this, text)
        val app = applicationContext
        Thread {
            val msg = try { Api.sendSecret(app, text, 60); "Password sent to your devices (cleared there after a minute)" }
            catch (e: Exception) { "Could not send the password (is Tailscale on?)" }
            if (tell || msg.startsWith("Could")) window.decorView.post { Toast.makeText(app, msg, Toast.LENGTH_SHORT).show() }
        }.start()
    }

    private fun toast(s: String) = Toast.makeText(applicationContext, s, Toast.LENGTH_SHORT).show()
}
