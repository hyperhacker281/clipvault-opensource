package org.selfhosted.clipvault

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.os.PowerManager
import android.text.InputType
import android.util.TypedValue
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView
import android.widget.Toast

/** Plain settings screen built in code (no layout files needed). */
class SettingsActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val dp = { v: Int -> TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt() }
        val col = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(20), dp(28), dp(20), dp(28)) }
        fun label(t: String, size: Float = 14f, top: Int = 18) = TextView(this).apply {
            text = t; textSize = size; setPadding(0, dp(top), 0, dp(4))
        }.also { col.addView(it) }

        label("Clipvault settings", 22f, 0)
        label("Connection: " + SyncService.lastStatus, 13f, 6)
        label("Automatic sending: " + ClipWatcher.status(this).getString("text"), 13f, 4)
        label("Device name (shown on clips you send)")
        val device = EditText(this).apply { setText(Prefs.device(this@SettingsActivity)); isSingleLine = true }.also { col.addView(it) }
        label("Server address")
        val url = EditText(this).apply {
            setText(Prefs.url(this@SettingsActivity)); isSingleLine = true
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
        }.also { col.addView(it) }
        val bg = Switch(this).apply { text = "Keep sync running in the background (and after restart)"; isChecked = Prefs.background(this@SettingsActivity); setPadding(0, dp(18), 0, 0) }.also { col.addView(it) }
        val auto = Switch(this).apply { text = "Put text from other devices on this phone's clipboard automatically"; isChecked = Prefs.autoCopy(this@SettingsActivity); setPadding(0, dp(14), 0, 0) }.also { col.addView(it) }
        val sendOpen = Switch(this).apply { text = "Send what I copied automatically when I open Clipvault"; isChecked = Prefs.autoSendOnOpen(this@SettingsActivity); setPadding(0, dp(14), 0, 0) }.also { col.addView(it) }

        val sens = Switch(this).apply { text = "Share passwords with my devices: what a password manager copies goes straight onto their clipboards, is cleared after a minute and never stored"; isChecked = Prefs.sendSensitive(this@SettingsActivity); setPadding(0, dp(14), 0, 0) }.also { col.addView(it) }

        val pm = getSystemService(PowerManager::class.java)
        val battery = Button(this).apply {
            text = if (pm.isIgnoringBatteryOptimizations(packageName)) "Background: allowed (no battery limit)" else "Allow running in the background"
            setOnClickListener { MainActivity.askBattery(this@SettingsActivity) }
        }
        col.addView(battery, ViewGroup.MarginLayoutParams(-1, -2).apply { topMargin = dp(18) })

        val save = Button(this).apply {
            text = "Save"
            setOnClickListener {
                val before = Prefs.url(this@SettingsActivity)
                Prefs.save(this@SettingsActivity, url.text.toString(), device.text.toString(), auto.isChecked, bg.isChecked)
                Prefs.setAutoSendOnOpen(this@SettingsActivity, sendOpen.isChecked)
                Prefs.setSendSensitive(this@SettingsActivity, sens.isChecked)
                if (bg.isChecked) SyncService.start(this@SettingsActivity, SyncService.ACTION_RESTART)
                else stopService(Intent(this@SettingsActivity, SyncService::class.java))
                if (before != Prefs.url(this@SettingsActivity))
                    startActivity(Intent(this@SettingsActivity, MainActivity::class.java).putExtra("reload", true).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP))
                Toast.makeText(this@SettingsActivity, "Saved", Toast.LENGTH_SHORT).show()
                finish()
            }
        }
        col.addView(save, ViewGroup.MarginLayoutParams(-1, -2).apply { topMargin = dp(10) })

        label("How to send from this phone", 16f, 26)
        label("• Notification: tap “Send clipboard” in the Clipvault notification.\n" +
              "• Quick Settings: pull down twice, edit tiles, add “Send clipboard”.\n" +
              "• Long-press the Clipvault icon → Send clipboard.\n" +
              "• Share any photo, file or text → Clipvault.\n" +
              "• Or just open Clipvault: what you copied is sent by itself.\n" +
              "Android does not let apps read the clipboard in the background, so without the one-time setup from a computer " +
              "(clipvault-phone-setup.cmd on the Clipvault page) sending takes one tap. With it, what you copy is sent by itself. " +
              "Receiving is automatic. Tailscale must be on.", 13f, 4)
        label("If clips stop arriving while the phone sleeps", 16f, 22)
        label("• Tap “Allow running in the background” above.\n" +
              "• Phone settings → Apps → Clipvault → Battery → Unrestricted (Samsung: also remove it from “Sleeping apps”; Xiaomi: Autostart on).\n" +
              "• Do the same for the Tailscale app, and turn on “Always-on VPN” for Tailscale in Android's VPN settings.", 13f, 4)
        label("Version ${BuildConfigLite.versionName(this)}", 12f, 20)
        setContentView(ScrollView(this).apply { addView(col) })
    }
}
