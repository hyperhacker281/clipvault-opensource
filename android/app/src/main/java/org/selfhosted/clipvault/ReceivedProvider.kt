package org.selfhosted.clipvault

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import java.io.File
import java.io.FileNotFoundException

/**
 * Serves received photos and files (Received, in the app's private storage) to whatever app pastes, opens or
 * shares them (a tiny FileProvider; the app has no libraries). Not exported: Android grants read access per
 * item. content://org.selfhosted.clipvault.received/<entry id>/<file name or folder/.../name>
 */
class ReceivedProvider : ContentProvider() {
    companion object {
        const val AUTHORITY = "org.selfhosted.clipvault.received"
        fun dir(ctx: android.content.Context) = Received.dir(ctx)
        fun uriFor(id: String, rel: String): Uri = Uri.Builder().scheme("content").authority(AUTHORITY).appendPath(id)
            .apply { rel.split('/').filter { it.isNotEmpty() }.forEach { appendPath(it) } }.build()
        fun mimeOf(name: String): String =
            MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream"
    }

    private fun fileFor(uri: Uri): File {
        val seg = uri.pathSegments
        if (seg.size < 2 || seg.any { it == ".." || it == "." }) throw FileNotFoundException()
        val base = dir(context!!).canonicalFile
        val f = seg.fold(base) { d, s -> File(d, s) }.canonicalFile
        if (!f.path.startsWith(base.path + File.separator) || !f.isFile) throw FileNotFoundException()
        return f
    }

    override fun onCreate() = true
    override fun getType(uri: Uri): String = mimeOf(uri.lastPathSegment ?: "")
    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor =
        ParcelFileDescriptor.open(fileFor(uri), ParcelFileDescriptor.MODE_READ_ONLY)

    override fun query(uri: Uri, projection: Array<out String>?, selection: String?, args: Array<out String>?, sort: String?): Cursor {
        val f = fileFor(uri)
        val cols = projection ?: arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
        return MatrixCursor(cols, 1).apply {
            addRow(cols.map { if (it == OpenableColumns.SIZE) f.length() else if (it == OpenableColumns.DISPLAY_NAME) f.name else null })
        }
    }

    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, selection: String?, args: Array<out String>?) = 0
    override fun update(uri: Uri, values: ContentValues?, selection: String?, args: Array<out String>?) = 0
}
