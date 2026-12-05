package org.selfhosted.clipvault

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.MediaStore
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * Photos and files this phone received from Clipvault clips, kept in the app's private storage. Each lives as
 * long as its clip (1 day unless pinned) unless the owner moves it to their folder (Received page: "Move to
 * folder"), which keeps it for good.
 * Layout: files/received/<entry id>/<name or folder/...>, plus files/received/index.json.
 */
object Received {
    private const val CH = "received-quiet"
    private const val NID = 9001
    private val lock = Any()
    private val main = android.os.Handler(android.os.Looper.getMainLooper())
    fun dir(ctx: Context) = File(ctx.filesDir, "received")
    private fun indexFile(ctx: Context) = File(dir(ctx), "index.json")

    private fun load(ctx: Context): JSONArray = try { JSONArray(indexFile(ctx).readText()) } catch (e: Exception) { JSONArray() }
    private fun save(ctx: Context, a: JSONArray) { dir(ctx).mkdirs(); indexFile(ctx).writeText(a.toString()) }
    private fun each(a: JSONArray) = (0 until a.length()).map { a.getJSONObject(it) }

    fun newEntryDir(ctx: Context): Pair<String, File> {
        val id = java.util.UUID.randomUUID().toString().replace("-", "").take(16)
        return id to File(dir(ctx), id).apply { mkdirs() }
    }

    /** Registers files already written into the entry's folder. [files] are paths relative to it. */
    fun add(ctx: Context, id: String, name: String, from: String, files: List<String>, expires: Long, clipId: String?, image: Boolean): JSONObject {
        val base = File(dir(ctx), id)
        val e = JSONObject().put("id", id).put("name", name).put("from", from).put("at", System.currentTimeMillis())
            .put("expires", expires).put("files", JSONArray(files)).put("image", image)
            .put("size", files.sumOf { File(base, it).length() })
        if (clipId != null) e.put("clip", clipId)
        synchronized(lock) { val a = load(ctx); a.put(e); save(ctx, a) }
        changed(ctx)
        return e
    }

    fun get(ctx: Context, id: String): JSONObject? = synchronized(lock) { each(load(ctx)).firstOrNull { it.optString("id") == id } }
    fun byClip(ctx: Context, clipId: String): JSONObject? = synchronized(lock) { each(load(ctx)).firstOrNull { it.optString("clip") == clipId } }

    /** The open Clipvault page (MainActivity) gets the Received page's state as JSON whenever it changes. */
    @Volatile var listener: ((String) -> Unit)? = null
    @Volatile private var app: Context? = null
    private val push = Runnable {
        val l = listener ?: return@Runnable
        val a = app ?: return@Runnable
        try { l(state(a).toString()) } catch (e: Exception) { android.util.Log.w("Clipvault", "received state", e) }
    }
    fun changed(ctx: Context? = null) {
        if (ctx != null) app = ctx.applicationContext
        main.removeCallbacks(push); main.postDelayed(push, 250)
    }

    /** What the Received page shows: the files and the folder settings. */
    fun state(ctx: Context): JSONObject {
        app = ctx.applicationContext
        return JSONObject().put("platform", "android").put("received", list(ctx))
            .put("settings", JSONObject().put("folder", folderLabel(ctx)).put("autoMove", Prefs.autoMove(ctx)))
    }

    /** For the Received page: newest first; entries already moved (kept only for the clipboard) are hidden. */
    fun list(ctx: Context): JSONArray {
        val out = JSONArray()
        synchronized(lock) {
            each(load(ctx)).filter { !it.optBoolean("moved") }.sortedByDescending { it.optLong("at") }.forEach {
                out.put(JSONObject().put("id", it.optString("id")).put("name", it.optString("name")).put("size", it.optLong("size"))
                    .put("from", it.optString("from")).put("at", it.optLong("at")).put("expires", it.optLong("expires"))
                    .put("files", it.optJSONArray("files")?.length() ?: 1).put("image", it.optBoolean("image")))
            }
        }
        return out
    }

    fun remove(ctx: Context, id: String) {
        synchronized(lock) {
            val a = load(ctx)
            val keep = JSONArray()
            each(a).forEach { if (it.optString("id") != id) keep.put(it) }
            save(ctx, keep)
        }
        File(dir(ctx), id).deleteRecursively()
        changed(ctx)
    }

    /** The clip expired or was deleted on the server: its received copy goes too (unless it was moved). */
    fun dropClip(ctx: Context, clipId: String) { byClip(ctx, clipId)?.let { remove(ctx, it.optString("id")) } }

    fun sweep(ctx: Context) {
        val now = System.currentTimeMillis()
        val all = synchronized(lock) { each(load(ctx)) }
        all.filter { val x = it.optLong("expires"); x in 1 until now }.forEach { remove(ctx, it.optString("id")) }
        // folders the index doesn't know (a transfer that was interrupted) older than a day
        val known = all.map { it.optString("id") }.toSet()
        dir(ctx).listFiles()?.forEach { if (it.isDirectory && it.name !in known && now - it.lastModified() > 86_400_000L) it.deleteRecursively() }
        // the image cache of versions up to 1.0.16
        File(ctx.cacheDir, "received").deleteRecursively()
        // copies kept by versions with the removed local-network sharing (outbox)
        File(ctx.filesDir, "outbox").deleteRecursively()
    }

    fun files(ctx: Context, e: JSONObject): List<Pair<String, File>> {
        val base = File(dir(ctx), e.optString("id"))
        val a = e.optJSONArray("files") ?: return emptyList()
        return (0 until a.length()).map { a.getString(it) to File(base, a.getString(it)) }.filter { it.second.isFile }
    }

    fun uri(e: JSONObject, rel: String): Uri = ReceivedProvider.uriFor(e.optString("id"), rel)

    // ---------- the owner's folder ----------
    fun folderLabel(ctx: Context): String {
        val t = Prefs.folderTree(ctx) ?: return "Downloads/Clipvault"
        return try { DocumentsContract.getTreeDocumentId(Uri.parse(t)).substringAfter(':').ifEmpty { "your folder" } } catch (e: Exception) { "your folder" }
    }

    /** Copies the entry to the owner's folder. Unless [keepCopy] (a photo still on the clipboard), the private copy goes. */
    fun move(ctx: Context, id: String, keepCopy: Boolean = false): Boolean {
        val e = get(ctx, id) ?: return false
        val files = files(ctx, e)
        if (files.isEmpty()) return false
        val sub = if (files.size > 1 || files[0].first.contains('/')) safe(e.optString("name").ifEmpty { "files" }) else null
        val tree = Prefs.folderTree(ctx)?.let { Uri.parse(it) }
        for ((rel, f) in files) {
            val mime = ReceivedProvider.mimeOf(f.name)
            if (tree != null) toTree(ctx, tree, listOfNotNull(sub) + rel.split('/').dropLast(1), f.name, mime, f)
            else toDownloads(ctx, (listOf("Clipvault") + listOfNotNull(sub) + rel.split('/').dropLast(1)).joinToString("/"), f.name, mime, f)
        }
        if (keepCopy) {
            synchronized(lock) {
                val a = load(ctx)
                each(a).firstOrNull { it.optString("id") == id }?.put("moved", true)
                save(ctx, a)
            }
            changed(ctx)
        } else remove(ctx, id)
        return true
    }

    private fun safe(n: String) = n.replace(Regex("[\\u0000-\\u001f:*?\"<>|/\\\\]"), "_").trim().trimEnd('.').ifEmpty { "files" }.take(100)

    private fun toDownloads(ctx: Context, sub: String, name: String, mime: String, f: File) {
        if (Build.VERSION.SDK_INT >= 29) {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, name)
                put(MediaStore.Downloads.MIME_TYPE, mime)
                put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/" + sub)
            }
            val r = ctx.contentResolver
            val uri = r.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: throw java.io.IOException("Could not save to Downloads")
            try { r.openOutputStream(uri)!!.use { out -> f.inputStream().use { it.copyTo(out) } } }
            catch (e: Exception) { r.delete(uri, null, null); throw e }
        } else {
            val d = File(ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), sub).apply { mkdirs() }
            f.copyTo(File(d, name), overwrite = true)
        }
    }

    private fun toTree(ctx: Context, tree: Uri, dirs: List<String>, name: String, mime: String, f: File) {
        val r = ctx.contentResolver
        var parent = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
        for (d in dirs) parent = childDir(ctx, tree, parent, d)
        val doc = DocumentsContract.createDocument(r, parent, mime, name) ?: throw java.io.IOException("Could not create $name")
        r.openOutputStream(doc)!!.use { out -> f.inputStream().use { it.copyTo(out) } }
    }

    /** An existing sub folder of [parent] with this name, or a new one. */
    private fun childDir(ctx: Context, tree: Uri, parent: Uri, name: String): Uri {
        val r = ctx.contentResolver
        val kids = DocumentsContract.buildChildDocumentsUriUsingTree(tree, DocumentsContract.getDocumentId(parent))
        r.query(kids, arrayOf(DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_MIME_TYPE), null, null, null)?.use { c ->
            while (c.moveToNext()) if (c.getString(1) == name && c.getString(2) == DocumentsContract.Document.MIME_TYPE_DIR)
                return DocumentsContract.buildDocumentUriUsingTree(tree, c.getString(0))
        }
        return DocumentsContract.createDocument(r, parent, DocumentsContract.Document.MIME_TYPE_DIR, name) ?: throw java.io.IOException("Could not create folder $name")
    }

    // ---------- open / share / notify ----------
    fun viewIntent(ctx: Context, e: JSONObject): Intent? {
        val (rel, f) = files(ctx, e).firstOrNull() ?: return null
        return Intent(Intent.ACTION_VIEW).setDataAndType(uri(e, rel), ReceivedProvider.mimeOf(f.name))
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
    }

    fun shareIntent(ctx: Context, e: JSONObject): Intent? {
        val fs = files(ctx, e)
        if (fs.isEmpty()) return null
        val i = if (fs.size == 1) Intent(Intent.ACTION_SEND).setType(ReceivedProvider.mimeOf(fs[0].second.name)).putExtra(Intent.EXTRA_STREAM, uri(e, fs[0].first))
        else Intent(Intent.ACTION_SEND_MULTIPLE).setType("*/*").putParcelableArrayListExtra(Intent.EXTRA_STREAM, ArrayList(fs.map { uri(e, it.first) }))
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        return Intent.createChooser(i, "Share").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }

    /**
     * One quiet notification for received files (no sound, no pop-up), replaced by each new file:
     * "report.pdf from Laptop" with Open / Share / Move, and how many more are waiting in Clipvault.
     */
    fun notifyNew(ctx: Context, e: JSONObject, text: String) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        try { nm.deleteNotificationChannel("received-files") } catch (_: Exception) {}   // the loud channel of 1.0.19
        nm.createNotificationChannel(NotificationChannel(CH, "Received files", NotificationManager.IMPORTANCE_LOW).apply {
            description = "Files from your other devices (silent)"; setShowBadge(false)
        })
        val nid = NID
        val waiting = list(ctx).length()
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val openApp = PendingIntent.getActivity(ctx, nid, Intent(ctx, MainActivity::class.java).putExtra("openReceived", true)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP), flags)
        val more = if (waiting > 1) " · $waiting files in Clipvault" else ""
        val b = Notification.Builder(ctx, CH).setSmallIcon(R.drawable.ic_notif).setContentTitle(e.optString("name") + " from " + e.optString("from"))
            .setContentText(text).setSubText(more.removePrefix(" · ").ifEmpty { null }).setStyle(Notification.BigTextStyle().bigText(text))
            .setOnlyAlertOnce(true).setAutoCancel(true).setContentIntent(openApp)
        viewIntent(ctx, e)?.let { v ->
            val pi = PendingIntent.getActivity(ctx, nid + 1, v, flags)
            b.setContentIntent(pi)
            b.addAction(Notification.Action.Builder(null, "Open", pi).build())
        }
        shareIntent(ctx, e)?.let { b.addAction(Notification.Action.Builder(null, "Share", PendingIntent.getActivity(ctx, nid + 2, it, flags)).build()) }
        val move = Intent(ctx, SyncService::class.java).setAction(SyncService.ACTION_MOVE).putExtra("entry", e.optString("id"))
        b.addAction(Notification.Action.Builder(null, "Move to folder", PendingIntent.getForegroundService(ctx, nid + 3, move, flags)).build())
        nm.notify(nid, b.build())
    }

    fun cancelNotice(ctx: Context, id: String) = ctx.getSystemService(NotificationManager::class.java).cancel(NID)
}
