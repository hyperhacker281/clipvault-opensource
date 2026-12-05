package org.selfhosted.clipvault

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import org.json.JSONObject
import java.io.File

/**
 * What happens with a photo or file that arrives from another device (downloaded from the server):
 *  - photos up to 25 MB always, other files up to 25 MB only when not on mobile data (on mobile data you get
 *    a notification with a Download button), bigger ones only on request;
 *  - photos the Samsung/Android clipboard understands (jpg, png, webp, gif; HEIC converted) go on the clipboard;
 *  - everything lands in Received (Received page), kept as long as its clip unless moved to your folder.
 */
object Receiver {
    const val AUTO_MAX = 25L * 1024 * 1024
    private const val CH_WAIT = "waiting-quiet"
    private val CLIP_IMAGES = setOf("image/jpeg", "image/png", "image/webp", "image/gif")
    private val main = Handler(Looper.getMainLooper())
    private val handled = java.util.Collections.synchronizedSet(LinkedHashSet<String>())

    fun handle(ctx: Context, c: JSONObject, setStatus: (String) -> Unit, force: Boolean = false) {
        val id = str(c, "id")
        if (!handled.add(id) && !force) return   // a reconnect or catch-up must never fetch the same clip twice
        if (handled.size > 300) handled.iterator().let { it.next(); it.remove() }
        val from = str(c, "device")
        val kind = str(c, "kind")
        val size = c.optLong("size")
        val image = kind == "image"
        if (!force && size > AUTO_MAX) { later(ctx, c, "${label(c)} (${mb(size)}) is too big to download automatically."); setStatus("Big file from $from · tap the notification to get it"); return }
        if (!force && !image && Lan.metered(ctx)) { later(ctx, c, "${label(c)} (${mb(size)}) was not downloaded because you are on mobile data."); setStatus("File from $from waits for Wi-Fi or a tap"); return }
        val (entryId, dir) = Received.newEntryDir(ctx)
        try {
            val rels = fetchAll(ctx, c, dir) ?: throw java.io.IOException("download failed")
            deliver(ctx, c, entryId, dir, rels, setStatus)
        } catch (e: Exception) {
            dir.deleteRecursively()
            setStatus("Could not get the file from $from: ${e.message}")
        }
    }

    /** Downloads every file of the clip into [dir]; returns their paths relative to it, or null. */
    private fun fetchAll(ctx: Context, c: JSONObject, dir: File): List<String>? {
        val id = str(c, "id")
        val out = mutableListOf<String>()
        if (str(c, "kind") == "bundle") {
            val files = c.optJSONArray("files") ?: return null
            for (i in 0 until files.length()) {
                val f = files.getJSONObject(i)
                val rel = safeRel(str(f, "name"), "file-${i + 1}")
                val dest = File(dir, rel).apply { parentFile?.mkdirs() }
                if (!download(ctx, "/api/clips/$id/files/${str(f, "id")}/raw", dest)) return null
                out.add(rel)
            }
        } else {
            val rel = safeRel(str(c, "filename"), defaultName(str(c, "kind"), str(c, "mime").lowercase()))
            val dest = File(dir, rel)
            if (!download(ctx, "/api/clips/$id/raw", dest)) return null
            out.add(rel)
        }
        return out
    }

    private fun deliver(ctx: Context, c: JSONObject, entryId: String, dir: File, rels: List<String>, setStatus: (String) -> Unit) {
        val from = str(c, "device")
        val id = str(c, "id")
        val expires = if (c.isNull("expires_at")) 0L else c.optLong("expires_at")
        val name = if (rels.size == 1) rels[0].substringAfterLast('/') else str(c, "filename").ifEmpty { "${rels.size} files" }
        if (str(c, "kind") == "image" && rels.size == 1) {
            val orig = File(dir, rels[0])
            var clipFile: File? = orig
            var type = str(c, "mime").lowercase().ifEmpty { ReceivedProvider.mimeOf(orig.name) }
            if (type !in CLIP_IMAGES) {
                // HEIC (iPad photos) and other formats: a JPG copy next to the original, just for pasting
                val jpg = File(dir, ".clipboard-" + orig.name.substringBeforeLast('.') + ".jpg")
                clipFile = toJpeg(orig, jpg)
                if (clipFile == null && Regex("image/hei[cf]").matches(type)) clipFile = if (download(ctx, "/api/clips/$id/raw?as=jpeg", jpg)) jpg else null
                type = "image/jpeg"
            }
            val e = Received.add(ctx, entryId, name, from, rels, expires, id, true)
            if (clipFile != null) {
                val uri = ReceivedProvider.uriFor(entryId, clipFile.relativeTo(dir).path.replace('\\', '/'))
                main.post {
                    ClipWatcher.lastWrite = SystemClock.elapsedRealtime()
                    ctx.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData(ClipDescription("Clipvault image", arrayOf(type)), ClipData.Item(uri)))
                }
                Prefs.lastReceivedUri = uri.toString()
                setStatus("On your clipboard from $from: image $name")
            } else Received.notifyNew(ctx, e, "$name received (this picture can't go on the clipboard).")
            if (Prefs.autoMove(ctx)) try { Received.move(ctx, entryId, keepCopy = true) } catch (_: Exception) {}
            return
        }
        val e = Received.add(ctx, entryId, name, from, rels, expires, id, false)
        if (Prefs.autoMove(ctx)) {
            try { Received.move(ctx, entryId); setStatus("Saved from $from to ${Received.folderLabel(ctx)}: $name"); return } catch (_: Exception) {}
        }
        Received.notifyNew(ctx, e, "Received. Kept 1 day unless you move it.")
        setStatus("Received from $from: $name")
    }

    /** A notification with a Download button for files that were not fetched automatically. */
    private fun later(ctx: Context, c: JSONObject, text: String) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        try { nm.deleteNotificationChannel("waiting-files") } catch (_: Exception) {}
        nm.createNotificationChannel(NotificationChannel(CH_WAIT, "Files waiting", NotificationManager.IMPORTANCE_LOW).apply {
            description = "Files from your other devices that were not downloaded automatically (mobile data, size)"
        })
        val id = str(c, "id")
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val dl = PendingIntent.getForegroundService(ctx, id.hashCode() + 7, Intent(ctx, SyncService::class.java).setAction(SyncService.ACTION_FETCH).putExtra("clip", id), flags)
        val open = PendingIntent.getActivity(ctx, id.hashCode() + 8, Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), flags)
        nm.notify(id.hashCode(), Notification.Builder(ctx, CH_WAIT).setSmallIcon(R.drawable.ic_notif)
            .setContentTitle("From " + str(c, "device")).setContentText(text).setStyle(Notification.BigTextStyle().bigText(text))
            .setContentIntent(open).setAutoCancel(true)
            .addAction(Notification.Action.Builder(null, "Download", dl).build()).build())
    }

    /** "Download" tapped: fetch it now, whatever the network or size. */
    fun fetchNow(ctx: Context, clipId: String, setStatus: (String) -> Unit) {
        ctx.getSystemService(NotificationManager::class.java).cancel(clipId.hashCode())
        try { handle(ctx, Api.getJson(ctx, "/api/clips/$clipId"), setStatus, force = true) }
        catch (e: Exception) { setStatus("Could not get it: ${e.message}") }
    }

    /** The clip is gone: its waiting notification goes too. */
    fun forget(ctx: Context, clipId: String) = ctx.getSystemService(NotificationManager::class.java).cancel(clipId.hashCode())

    private fun download(ctx: Context, path: String, dest: File): Boolean {
        val conn = Api.open(ctx, path)
        conn.readTimeout = 120_000
        try {
            if (conn.responseCode >= 400) return false
            conn.inputStream.use { input -> dest.outputStream().use { input.copyTo(it, 256 * 1024) } }
            return true
        } catch (e: Exception) { dest.delete(); throw e } finally { conn.disconnect() }
    }

    /** org.json's optString turns a JSON null into the text "null"; we want "" for missing values. */
    private fun str(o: JSONObject, k: String): String = if (o.isNull(k)) "" else o.optString(k)
    private fun mb(n: Long) = if (n >= 1048576) "${n / 1048576} MB" else "${maxOf(1L, n / 1024)} KB"
    private fun label(c: JSONObject) = str(c, "filename").ifEmpty { if (str(c, "kind") == "image") "a photo" else "a file" }

    /** Any image Android can decode (HEIC/HEIF since Android 9, AVIF, BMP…) re-encoded as JPG; null if it can't. */
    private fun toJpeg(src: File, dest: File): File? {
        var bmp: android.graphics.Bitmap? = null
        if (Build.VERSION.SDK_INT >= 28) try {
            bmp = android.graphics.ImageDecoder.decodeBitmap(android.graphics.ImageDecoder.createSource(src)) { d, _, _ ->
                d.allocator = android.graphics.ImageDecoder.ALLOCATOR_SOFTWARE
            }
        } catch (e: Throwable) { android.util.Log.w("Clipvault", "ImageDecoder failed for ${src.name} (${src.length()} bytes)", e) }
        if (bmp == null) try { bmp = android.graphics.BitmapFactory.decodeFile(src.path) }
            catch (e: Throwable) { android.util.Log.w("Clipvault", "BitmapFactory failed for ${src.name}", e) }
        if (bmp == null) { android.util.Log.w("Clipvault", "could not decode ${src.name}"); return null }
        return try {
            dest.outputStream().use { bmp.compress(android.graphics.Bitmap.CompressFormat.JPEG, 92, it) }
            bmp.recycle(); dest
        } catch (e: Throwable) { android.util.Log.w("Clipvault", "JPEG encode failed", e); null }
    }

    /** A file name, or folder/name inside a group, that is safe and stays inside the entry's folder. */
    private fun safeRel(n: String, fallback: String): String {
        val parts = n.replace('\\', '/').split('/').filter { it.isNotEmpty() && it != "." && it != ".." }
            .map { it.replace(Regex("[\\u0000-\\u001f:*?\"<>|]"), "_").trim().trimEnd('.').take(120) }.filter { it.isNotEmpty() }
        return if (parts.isEmpty()) fallback else parts.joinToString("/")
    }

    private fun defaultName(kind: String, mime: String) = when (mime) {
        "image/png" -> "image.png"; "image/jpeg" -> "photo.jpg"; "image/webp" -> "image.webp"; "image/gif" -> "image.gif"
        "image/heic" -> "photo.heic"; "image/heif" -> "photo.heif"; "application/pdf" -> "document.pdf"; "text/plain" -> "text.txt"
        else -> if (kind == "image") "image" else "file"
    }
}
