package org.selfhosted.clipvault

import android.content.Context
import android.os.Build

/** Small wrapper around the app's settings. */
object Prefs {
    private const val FILE = "clipvault"
    const val DEFAULT_URL = "https://clipvault.example.invalid"

    private fun sp(ctx: Context) = ctx.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    fun url(ctx: Context): String = (sp(ctx).getString("url", null) ?: DEFAULT_URL).trimEnd('/')
    fun device(ctx: Context): String =
        sp(ctx).getString("device", null) ?: (Build.MODEL ?: "Android").take(40)
    /** Put text copied on other devices on this phone's clipboard automatically. */
    fun autoCopy(ctx: Context): Boolean = sp(ctx).getBoolean("autoCopy", true)
    /** Keep the live connection running in the background (and start it after a reboot). */
    fun background(ctx: Context): Boolean = sp(ctx).getBoolean("background", true)
    fun askedBattery(ctx: Context): Boolean = sp(ctx).getBoolean("askedBattery", false)
    /** Send the clipboard automatically whenever Clipvault comes to the front (Android's limit: only then can it read). */
    fun autoSendOnOpen(ctx: Context): Boolean = sp(ctx).getBoolean("autoSendOnOpen", true)
    fun setAutoSendOnOpen(ctx: Context, v: Boolean) = sp(ctx).edit().putBoolean("autoSendOnOpen", v).apply()
    /**
     * Passwords copied in a password manager (clips marked sensitive) go straight onto the other devices'
     * clipboards: relayed live, cleared after a minute, never stored in the history.
     */
    fun sendSensitive(ctx: Context): Boolean = sp(ctx).getBoolean("sharePasswords", true)
    fun setSendSensitive(ctx: Context, v: Boolean) = sp(ctx).edit().putBoolean("sharePasswords", v).apply()

    // ---------- received files ----------
    fun autoMove(ctx: Context): Boolean = sp(ctx).getBoolean("autoMove", false)
    fun setAutoMove(ctx: Context, v: Boolean) = sp(ctx).edit().putBoolean("autoMove", v).apply()
    /** Folder picked for "Move" (a document tree), or null for Downloads/Clipvault. */
    fun folderTree(ctx: Context): String? = sp(ctx).getString("folderTree", null)
    fun setFolderTree(ctx: Context, v: String?) = sp(ctx).edit().putString("folderTree", v).apply()

    /** Fingerprint of what was on the clipboard when we last looked or wrote it, so nothing is sent twice. */
    fun lastSeen(ctx: Context): String? = sp(ctx).getString("lastSeen", null)
    fun markSeen(ctx: Context, text: String) = sp(ctx).edit().putString("lastSeen", hash(text)).apply()
    fun hash(text: String): String = java.security.MessageDigest.getInstance("SHA-256")
        .digest(text.toByteArray()).joinToString("") { "%02x".format(it) }

    fun save(ctx: Context, url: String, device: String, autoCopy: Boolean, background: Boolean) {
        sp(ctx).edit()
            .putString("url", url.trim().trimEnd('/').ifEmpty { DEFAULT_URL })
            .putString("device", device.trim().take(40).ifEmpty { (Build.MODEL ?: "Android").take(40) })
            .putBoolean("autoCopy", autoCopy)
            .putBoolean("background", background)
            .apply()
    }
    fun setAskedBattery(ctx: Context) = sp(ctx).edit().putBoolean("askedBattery", true).apply()
    /** Newest clip already handled (so a reconnect never copies the same clip twice). */
    fun lastApplied(ctx: Context): String? = sp(ctx).getString("lastApplied", null)
    fun setLastApplied(ctx: Context, id: String) = sp(ctx).edit().putString("lastApplied", id).apply()

    /** Text this app itself last put on the clipboard (so "Send clipboard" doesn't bounce it back). */
    @Volatile var lastReceived: String? = null
    /** Image this app itself last put on the clipboard (so automatic sending doesn't bounce it back). */
    @Volatile var lastReceivedUri: String? = null
}
