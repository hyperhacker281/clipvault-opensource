package org.selfhosted.clipvault

import android.app.Activity
import android.content.ClipData
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.widget.Toast

/** "Share to Clipvault" from any app: text is sent straight away, files are handed to the service. */
class ShareActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val uris = ArrayList<Uri>()
        when (intent?.action) {
            Intent.ACTION_SEND -> {
                @Suppress("DEPRECATION")
                val u = intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
                if (u != null) uris.add(u)
            }
            Intent.ACTION_SEND_MULTIPLE -> {
                @Suppress("DEPRECATION")
                val list = intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)
                list?.let { uris.addAll(it) }
            }
        }
        if (uris.isNotEmpty()) {
            val i = Intent(this, SyncService::class.java).setAction(SyncService.ACTION_UPLOAD)
                .putParcelableArrayListExtra(SyncService.EXTRA_URIS, uris)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            // clipData carries the read permission for every file over to the service
            val cd = ClipData.newRawUri("files", uris[0])
            for (k in 1 until uris.size) cd.addItem(ClipData.Item(uris[k]))
            i.clipData = cd
            startForegroundService(i)
            Toast.makeText(this, if (uris.size == 1) "Sending to Clipvault…" else "Sending ${uris.size} files to Clipvault…", Toast.LENGTH_SHORT).show()
        } else {
            val text = intent?.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString().orEmpty()
            if (text.isBlank()) Toast.makeText(this, "Nothing to send", Toast.LENGTH_SHORT).show()
            else {
                val app = applicationContext
                Thread {
                    val msg = try { if (Api.sendText(app, text)) "Sent to your devices" else "Not sent: that is a password from the vault" }
                    catch (e: Exception) { "Could not send: ${e.message ?: "no connection (is Tailscale on?)"}" }
                    android.os.Handler(mainLooper).post { Toast.makeText(app, msg, Toast.LENGTH_SHORT).show() }
                }.start()
            }
        }
        finish()
    }
}
