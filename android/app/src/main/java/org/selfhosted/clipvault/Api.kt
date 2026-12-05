package org.selfhosted.clipvault

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import org.json.JSONObject
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

class ApiException(val status: Int, message: String) : IOException(message)

/** Talks to the Clipvault server (same API the web page uses). Call from a background thread. */
object Api {
    private const val DIRECT_MAX = 16L * 1024 * 1024 // bigger files go up in pieces
    private const val CHUNK = 8 * 1024 * 1024

    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8").replace("+", "%20")

    fun open(ctx: Context, path: String, method: String = "GET"): HttpURLConnection {
        val c = URL(Prefs.url(ctx) + path).openConnection() as HttpURLConnection
        c.requestMethod = method
        c.connectTimeout = 15_000
        c.readTimeout = 60_000
        c.setRequestProperty("X-Clipvault", "1")
        c.setRequestProperty("X-Device", enc(Prefs.device(ctx)))
        return c
    }

    private fun result(c: HttpURLConnection): JSONObject {
        val code = c.responseCode
        val body = (if (code >= 400) c.errorStream else c.inputStream)?.use { it.readBytes().toString(Charsets.UTF_8) } ?: ""
        c.disconnect()
        val json = try { JSONObject(body.ifEmpty { "{}" }) } catch (e: Exception) { JSONObject() }
        if (code >= 400) throw ApiException(code, json.optString("error", "Server said $code"))
        return json
    }

    private fun sendJson(ctx: Context, path: String, method: String, json: JSONObject): JSONObject {
        val c = open(ctx, path, method)
        val bytes = json.toString().toByteArray()
        c.doOutput = true
        c.setRequestProperty("Content-Type", "application/json")
        c.setFixedLengthStreamingMode(bytes.size)
        c.outputStream.use { it.write(bytes) }
        return result(c)
    }

    /** Returns false if the server ignored it (it was a password copied from the vault). */
    fun sendText(ctx: Context, text: String): Boolean {
        val r = sendJson(ctx, "/api/clips", "POST", JSONObject().put("text", text))
        return !r.optBoolean("ignored", false)
    }

    /** A password copied in a password manager: relayed live to the other devices' clipboards, never stored. */
    fun sendSecret(ctx: Context, text: String, clearSeconds: Int) {
        sendJson(ctx, "/api/clips/secret", "POST", JSONObject().put("text", text).put("clear", clearSeconds))
    }

    fun getJson(ctx: Context, path: String): JSONObject = result(open(ctx, path))

    fun fetchText(ctx: Context, clipId: String): String {
        val c = open(ctx, "/api/clips/$clipId/raw")
        val code = c.responseCode
        if (code >= 400) { c.disconnect(); throw ApiException(code, "Could not fetch clip") }
        return c.inputStream.use { it.readBytes().toString(Charsets.UTF_8) }.also { c.disconnect() }
    }

    class Item(val uri: Uri, val name: String, val mime: String, val size: Long)

    fun describe(ctx: Context, uri: Uri): Item {
        var name = uri.lastPathSegment?.substringAfterLast('/') ?: "file"
        var size = -1L
        ctx.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cur ->
            if (cur.moveToFirst()) {
                cur.getColumnIndex(OpenableColumns.DISPLAY_NAME).takeIf { it >= 0 }?.let { i -> cur.getString(i)?.let { name = it } }
                cur.getColumnIndex(OpenableColumns.SIZE).takeIf { it >= 0 && !cur.isNull(it) }?.let { size = cur.getLong(it) }
            }
        }
        val mime = ctx.contentResolver.getType(uri) ?: "application/octet-stream"
        return Item(uri, name, mime, size)
    }

    /** Reads up to [max] bytes, looping until full or end of stream. */
    private fun readFully(input: InputStream, buf: ByteArray, max: Int): Int {
        var n = 0
        while (n < max) { val r = input.read(buf, n, max - n); if (r < 0) break; n += r }
        return n
    }

    /** Uploads one file in 8 MB pieces; returns the upload id to finish it with. */
    private fun uploadPieces(ctx: Context, item: Item, progress: (Long) -> Unit): String {
        val uid = sendJson(ctx, "/api/uploads", "POST", JSONObject().put("size", item.size).put("name", item.name)).getString("uid")
        val buf = ByteArray(CHUNK)
        var offset = 0L
        ctx.contentResolver.openInputStream(item.uri)!!.use { input ->
            while (offset < item.size) {
                val n = readFully(input, buf, minOf(CHUNK.toLong(), item.size - offset).toInt())
                if (n <= 0) throw IOException("File ended early")
                var tries = 0
                while (true) {
                    try {
                        val c = open(ctx, "/api/uploads/$uid", "PUT")
                        c.doOutput = true
                        c.setRequestProperty("Content-Type", "application/octet-stream")
                        c.setRequestProperty("X-Offset", offset.toString())
                        c.setFixedLengthStreamingMode(n)
                        c.outputStream.use { it.write(buf, 0, n) }
                        result(c)
                        break
                    } catch (e: ApiException) {
                        throw e
                    } catch (e: IOException) {
                        if (++tries > 5) throw e
                        Thread.sleep(1000L * tries)
                    }
                }
                offset += n
                progress(n.toLong())
            }
        }
        return uid
    }

    private fun sendFile(ctx: Context, path: String, method: String, item: Item, progress: (Long) -> Unit): JSONObject {
        val known = item.size >= 0
        if (known && item.size > DIRECT_MAX) {
            val uid = uploadPieces(ctx, item, progress)
            val c = open(ctx, path, method)
            c.doOutput = true
            c.setRequestProperty("X-Upload", uid)
            c.setRequestProperty("X-Filename", enc(item.name))
            c.setRequestProperty("Content-Type", item.mime)
            c.setFixedLengthStreamingMode(0)
            c.outputStream.close()
            return result(c)
        }
        val c = open(ctx, path, method)
        c.doOutput = true
        c.setRequestProperty("X-Filename", enc(item.name))
        c.setRequestProperty("Content-Type", item.mime)
        if (known) c.setFixedLengthStreamingMode(item.size) else c.setChunkedStreamingMode(256 * 1024)
        ctx.contentResolver.openInputStream(item.uri)!!.use { input -> c.outputStream.use { out -> input.copyTo(out) } }
        progress(maxOf(item.size, 0))
        return result(c)
    }

    /** One file -> one clip; several -> one group clip (same as picking several files on the web page). */
    fun upload(ctx: Context, items: List<Item>, progress: (done: Long, total: Long) -> Unit) {
        val total = items.sumOf { maxOf(it.size, 0) }
        var done = 0L
        val step: (Long) -> Unit = { done += it; progress(done, total) }
        if (items.size == 1) { sendFile(ctx, "/api/clips", "POST", items[0], step); return }
        val title = "${items[0].name} + ${items.size - 1} more"
        val id = sendJson(ctx, "/api/clips/bundle", "POST",
            JSONObject().put("title", title).put("count", items.size).put("total", total)).getString("id")
        try {
            for (it in items) sendFile(ctx, "/api/clips/$id/files", "PUT", it, step)
            sendJson(ctx, "/api/clips/$id/done", "POST", JSONObject())
        } catch (e: Exception) {
            try { result(open(ctx, "/api/clips/$id", "DELETE")) } catch (_: Exception) {}
            throw e
        }
    }
}
