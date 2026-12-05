package org.selfhosted.clipvault

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.app.DownloadManager
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.PowerManager
import android.provider.Settings
import android.view.View
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import org.json.JSONObject

/** Shows the Clipvault web app (history, previews, vault) and starts the background sync. */
class MainActivity : Activity() {
    private lateinit var web: WebView
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var leavingOnPurpose = false  // file picker / fingerprint prompt: not really leaving the app

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        web = WebView(this)
        web.layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        web.setBackgroundColor(Color.TRANSPARENT)
        setContentView(web)
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            // the page uses this to show app-specific buttons
            userAgentString = "$userAgentString ClipvaultApp/${BuildConfigLite.versionName(this@MainActivity)}"
        }
        web.addJavascriptInterface(Bridge(), "ClipvaultApp")
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
                val url = req.url
                return if (url.host == Uri.parse(Prefs.url(this@MainActivity)).host) false
                else { try { startActivity(Intent(Intent.ACTION_VIEW, url)) } catch (_: Exception) {}; true }
            }
            override fun onReceivedError(view: WebView, req: WebResourceRequest, err: WebResourceError) {
                if (req.isForMainFrame) view.loadData(offlinePage(err.description?.toString() ?: ""), "text/html", "utf-8")
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, cb: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = cb
                leavingOnPurpose = true
                return try { startActivityForResult(params.createIntent().putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE), 7); true }
                catch (e: Exception) { fileCallback = null; false }
            }
        }
        web.setDownloadListener { url, _, disposition, mime, _ ->
            // only real Download buttons (…?download); a preview the WebView can't show must not land in Downloads
            if (url.startsWith("http") && !Uri.parse(url).queryParameterNames.contains("download")) return@setDownloadListener
            if (!url.startsWith("http")) { Toast.makeText(this, "Save this from a browser on a computer", Toast.LENGTH_LONG).show(); return@setDownloadListener }
            val name = URLUtil.guessFileName(url, disposition, mime)
            val req = DownloadManager.Request(Uri.parse(url))
                .setMimeType(mime)   // keeps a PDF a PDF (no .bin)
                .addRequestHeader("X-Clipvault", "1")
                .setTitle(name)
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
            getSystemService(DownloadManager::class.java).enqueue(req)
            Toast.makeText(this, "Downloading $name", Toast.LENGTH_SHORT).show()
        }
        if (savedInstanceState != null) web.restoreState(savedInstanceState)
        else web.loadUrl(Prefs.url(this) + if (intent?.getBooleanExtra("openVault", false) == true) "/#vault" else if (intent?.getBooleanExtra("openReceived", false) == true) "/#received" else "")
        // the Received page gets the received files and folder settings whenever they change
        Received.listener = { json -> runOnUiThread { if (ourPage()) web.evaluateJavascript("window.__cvNative && window.__cvNative('received', $json)", null) } }
        firstRunSetup()
    }

    private fun offlinePage(why: String) = """
        <html><body style="font-family:sans-serif;padding:32px;color:#555;background:#f4f5f7">
        <h2 style="color:#222">Can't reach Clipvault</h2>
        <p>Turn on <b>Tailscale</b> on this phone, then pull down or tap below.</p>
        <p style="font-size:13px">$why</p>
        <p><a href="${Prefs.url(this)}" style="font-size:18px">Try again</a></p></body></html>""".trimIndent()

    private fun firstRunSetup() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
        } else startSync()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        startSync()
    }

    private fun startSync() {
        if (Prefs.background(this)) SyncService.start(this)
        val pm = getSystemService(PowerManager::class.java)
        if (Prefs.background(this) && !pm.isIgnoringBatteryOptimizations(packageName) && !Prefs.askedBattery(this)) {
            Prefs.setAskedBattery(this)
            AlertDialog.Builder(this)
                .setTitle("Keep sync running")
                .setMessage("To receive clips while the phone is idle, allow Clipvault to run in the background (no battery limit). You can change this later in Clipvault settings.")
                .setPositiveButton("Allow") { _, _ -> askBattery(this) }
                .setNegativeButton("Not now", null)
                .show()
        }
    }

    override fun onResume() {
        super.onResume()
        inFront = true
        if (Prefs.background(this) && ClipWatcher.granted(this)) SyncService.start(this, SyncService.ACTION_WATCH)
    }

    override fun onPause() { super.onPause(); inFront = false }

    // Android lets only the app in front read the clipboard, so send it each time Clipvault comes to the front.
    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (!hasFocus) return
        leavingOnPurpose = false
        if (!Prefs.autoSendOnOpen(this)) return
        val clip = try { getSystemService(ClipboardManager::class.java).primaryClip } catch (e: Exception) { null }
        val text = clip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.text?.toString() ?: return
        val sensitive = clip.description?.extras?.getBoolean("android.content.extra.IS_SENSITIVE") == true
        if (text.isBlank() || text.length > 2_000_000) return
        val first = Prefs.lastSeen(this) == null
        if (Prefs.hash(text) == Prefs.lastSeen(this)) return
        Prefs.markSeen(this, text)
        if (first || text == Prefs.lastReceived) return  // first run: just remember what is there
        val app = applicationContext
        if (sensitive) {   // a password manager's copy goes live to the other devices only, never into the history
            if (Prefs.sendSensitive(this)) Thread { try { Api.sendSecret(app, text, 60) } catch (_: Exception) {} }.start()
            return
        }
        Thread {
            val msg = try { if (Api.sendText(app, text)) "Clipboard sent to your devices" else null }
            catch (e: Exception) { "Could not send the clipboard (is Tailscale on?)" }
            if (msg != null) runOnUiThread { Toast.makeText(app, msg, Toast.LENGTH_SHORT).show() }
        }.start()
    }

    // Leaving the app (Home, another app, screen off) locks the vault; sync keeps running in the background.
    override fun onStop() {
        super.onStop()
        if (!leavingOnPurpose) web.evaluateJavascript("window.__cvAppHidden && window.__cvAppHidden()", null)
        if (!leavingOnPurpose && Prefs.background(this) && ClipWatcher.granted(this)) SyncService.start(this, SyncService.ACTION_SELFCHECK)
    }

    /** From the "AI access request" notification: show the vault (unlock -> the approval opens by itself). */
    private fun openVault() {
        web.evaluateJavascript("document.querySelector('#tab-vault') && document.querySelector('#tab-vault').click()", null)
    }

    private fun jsCallback(id: String, ok: Boolean, data: String) {
        runOnUiThread { web.evaluateJavascript("window.__cvBio && window.__cvBio(${JSONObject.quote(id)}, $ok, ${JSONObject.quote(data)})", null) }
    }
    private fun ourPage(): Boolean = Uri.parse(web.url ?: "").host == Uri.parse(Prefs.url(this)).host

    override fun onDestroy() {
        if (Received.listener != null) Received.listener = null
        super.onDestroy()
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == 22) {   // the folder for "Move"
            val tree = data?.data
            if (resultCode == RESULT_OK && tree != null) {
                try { contentResolver.takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION) } catch (_: Exception) {}
                Prefs.setFolderTree(this, tree.toString())
                Received.changed(this)
            }
            return
        }
        if (requestCode == 7) {
            val cb = fileCallback; fileCallback = null
            val uris = mutableListOf<Uri>()
            if (resultCode == RESULT_OK && data != null) {
                data.clipData?.let { cd -> for (i in 0 until cd.itemCount) uris.add(cd.getItemAt(i).uri) }
                if (uris.isEmpty()) data.data?.let { uris.add(it) }
            }
            cb?.onReceiveValue(if (uris.isEmpty()) null else uris.toTypedArray())
        } else super.onActivityResult(requestCode, resultCode, data)
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        if (intent?.getBooleanExtra("reload", false) == true) web.loadUrl(Prefs.url(this))
        if (intent?.getBooleanExtra("openVault", false) == true) openVault()
        if (intent?.getBooleanExtra("openReceived", false) == true)
            web.evaluateJavascript("document.querySelector('#tab-received') && document.querySelector('#tab-received').click()", null)
    }

    /** The Received page's calls (see native.call in app.js); answered through window.__cvRpc. */
    private fun rpc(id: String, method: String, args: org.json.JSONArray) {
        fun reply(ok: Boolean, data: Any?) {
            val json = when (data) { null -> "null"; is JSONObject, is org.json.JSONArray -> data.toString(); is Boolean -> data.toString(); else -> JSONObject.quote(data.toString()) }
            runOnUiThread { web.evaluateJavascript("window.__cvRpc && window.__cvRpc(${JSONObject.quote(id)}, $ok, ${JSONObject.quote(json)})", null) }
        }
        val a = applicationContext
        Thread {
            try {
                when (method) {
                    "state" -> reply(true, Received.state(a))
                    "open", "share" -> {
                        val e = Received.get(a, args.getString(0)) ?: throw Exception("That file is gone")
                        val i = (if (method == "open") Received.viewIntent(a, e) else Received.shareIntent(a, e)) ?: throw Exception("That file is gone")
                        runOnUiThread { leavingOnPurpose = true; try { startActivity(i) } catch (ex: Exception) { Toast.makeText(this, "No app can open this file", Toast.LENGTH_SHORT).show() } }
                        reply(true, true)
                    }
                    "move" -> if (Received.move(a, args.getString(0))) { Received.cancelNotice(a, args.getString(0)); reply(true, Received.folderLabel(a)) } else reply(false, "That file is gone")
                    "delete" -> { Received.remove(a, args.getString(0)); Received.cancelNotice(a, args.getString(0)); reply(true, true) }
                    "pickFolder" -> runOnUiThread {
                        leavingOnPurpose = true
                        try { startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT_TREE), 22); reply(true, true) }
                        catch (e: Exception) { reply(false, "No folder picker") }
                    }
                    "set" -> {
                        if (args.getString(0) == "autoMove") Prefs.setAutoMove(a, args.getBoolean(1))
                        Received.changed(a); reply(true, true)
                    }
                    else -> reply(false, "Unknown call $method")
                }
            } catch (e: Exception) { reply(false, e.message ?: "Failed") }
        }.start()
    }

    override fun onSaveInstanceState(outState: Bundle) { super.onSaveInstanceState(outState); web.saveState(outState) }

    @Deprecated("Back handling for a plain Activity")
    override fun onBackPressed() {
        if (web.canGoBack()) { web.goBack(); return }
        @Suppress("DEPRECATION")
        super.onBackPressed()
    }

    /** Methods the page can call (only our own Clipvault page is ever loaded here). */
    inner class Bridge {
        @JavascriptInterface fun rpc(id: String, method: String, argsJson: String) {
            val args = try { org.json.JSONArray(argsJson) } catch (e: Exception) { org.json.JSONArray() }
            runOnUiThread { if (ourPage()) this@MainActivity.rpc(id, method, args) }
        }
        @JavascriptInterface fun sendClipboard() {
            runOnUiThread { leavingOnPurpose = true; startActivity(Intent(this@MainActivity, ClipSendActivity::class.java)) }
        }
        @JavascriptInterface fun openSettings() {
            runOnUiThread { leavingOnPurpose = true; startActivity(Intent(this@MainActivity, SettingsActivity::class.java)) }
        }
        /** Automatic sending (ClipWatcher): JSON {code, text} for the page's settings. */
        @JavascriptInterface fun autoSendStatus(): String = ClipWatcher.status(this@MainActivity).toString()
        @JavascriptInterface fun sendSensitive(): Boolean = Prefs.sendSensitive(this@MainActivity)
        @JavascriptInterface fun setSendSensitive(on: Boolean) { Prefs.setSendSensitive(this@MainActivity, on) }
        @JavascriptInterface fun autoSendRestart() { runOnUiThread { SyncService.start(this@MainActivity, SyncService.ACTION_WATCH_RESTART) } }
        @JavascriptInterface fun openOverlaySettings() {
            runOnUiThread {
                leavingOnPurpose = true
                try { startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName"))) } catch (_: Exception) {}
            }
        }
        @JavascriptInterface fun version(): String = BuildConfigLite.versionName(this@MainActivity)
        /** The page shows up under the app's own device name (one entry per device in the online list). */
        @JavascriptInterface fun deviceName(): String = Prefs.device(this@MainActivity)
        /** The page copied this text itself, so it must not be sent back as new. */
        @JavascriptInterface fun noteCopied(text: String) { Prefs.markSeen(this@MainActivity, text) }
        @JavascriptInterface fun bioStatus(): String = Bio.status(this@MainActivity)
        @JavascriptInterface fun bioEnabled(): Boolean = Bio.enabled(this@MainActivity)
        @JavascriptInterface fun bioDisable() { Bio.disable(this@MainActivity) }
        @JavascriptInterface fun bioEnroll(rawKeyB64: String, id: String) {
            runOnUiThread {
                if (!ourPage()) return@runOnUiThread
                leavingOnPurpose = true
                Bio.enroll(this@MainActivity, rawKeyB64) { ok, msg -> jsCallback(id, ok, msg) }
            }
        }
        @JavascriptInterface fun bioUnlock(id: String) {
            runOnUiThread {
                if (!ourPage()) return@runOnUiThread
                leavingOnPurpose = true
                Bio.unlock(this@MainActivity) { ok, data -> jsCallback(id, ok, data) }
            }
        }
    }

    companion object {
        /** Clipvault is on screen (ClipWatcher may only ask for log access then). */
        @Volatile var inFront = false

        @SuppressLint("BatteryLife")
        fun askBattery(a: Activity) {
            try { a.startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${a.packageName}"))) }
            catch (e: Exception) { a.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) }
        }
    }
}

/** Version without needing the generated BuildConfig class. */
object BuildConfigLite {
    fun versionName(ctx: android.content.Context): String =
        try { ctx.packageManager.getPackageInfo(ctx.packageName, 0).versionName ?: "?" } catch (e: Exception) { "?" }
}
