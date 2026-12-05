package org.selfhosted.clipvault

import android.app.Activity
import android.content.Context
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Fingerprint / screen-lock unlock for the vault. The vault key (never the master password) is
 * encrypted with an AES key that lives in the phone's secure hardware and can only be used right
 * after the owner proves who they are. Adding a new fingerprint makes that key unusable, so the
 * master password is needed again.
 */
object Bio {
    private const val ALIAS = "clipvault_vault_unlock"
    private const val PREFS = "clipvault_bio"

    private fun sp(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** "ready", "none" (no fingerprint / screen lock set up) or "unsupported" (Android < 9). */
    fun status(ctx: Context): String {
        if (Build.VERSION.SDK_INT < 28) return "unsupported"
        if (Build.VERSION.SDK_INT >= 30) {
            val bm = ctx.getSystemService(BiometricManager::class.java)
            val r = bm.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG or BiometricManager.Authenticators.DEVICE_CREDENTIAL)
            return if (r == BiometricManager.BIOMETRIC_SUCCESS) "ready" else "none"
        }
        val km = ctx.getSystemService(android.app.KeyguardManager::class.java)
        return if (km.isDeviceSecure) "ready" else "none"
    }

    fun enabled(ctx: Context) = sp(ctx).contains("ct")

    fun disable(ctx: Context) {
        sp(ctx).edit().clear().apply()
        try { KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry(ALIAS) } catch (_: Exception) {}
    }

    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setUserAuthenticationRequired(true)
            .setInvalidatedByBiometricEnrollment(true)
        if (Build.VERSION.SDK_INT >= 30) {
            spec.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL)
        }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run { init(spec.build()); generateKey() }
    }

    private fun prompt(a: Activity, title: String, cipher: Cipher, done: (Cipher?, String?) -> Unit) {
        if (Build.VERSION.SDK_INT < 28) { done(null, "Needs Android 9 or newer"); return }
        val b = BiometricPrompt.Builder(a).setTitle(title).setSubtitle("Clipvault vault")
        if (Build.VERSION.SDK_INT >= 30) {
            b.setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG or BiometricManager.Authenticators.DEVICE_CREDENTIAL)
        } else {
            b.setNegativeButton("Use master password", a.mainExecutor) { _, _ -> done(null, "cancelled") }
        }
        b.build().authenticate(BiometricPrompt.CryptoObject(cipher), CancellationSignal(), a.mainExecutor,
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) { done(result.cryptoObject?.cipher, null) }
                override fun onAuthenticationError(code: Int, msg: CharSequence) {
                    done(null, if (code == BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED || code == BiometricPrompt.BIOMETRIC_ERROR_CANCELED) "cancelled" else msg.toString())
                }
            })
    }

    /** Stores the vault key (base64) behind fingerprint / screen lock. */
    fun enroll(a: Activity, rawKeyB64: String, done: (Boolean, String) -> Unit) {
        try {
            disable(a)
            val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }
            prompt(a, "Turn on fingerprint unlock", c) { ok, err ->
                if (ok == null) { done(false, err ?: "failed"); return@prompt }
                try {
                    val ct = ok.doFinal(Base64.decode(rawKeyB64, Base64.NO_WRAP))
                    sp(a).edit().putString("iv", Base64.encodeToString(ok.iv, Base64.NO_WRAP))
                        .putString("ct", Base64.encodeToString(ct, Base64.NO_WRAP)).apply()
                    done(true, "")
                } catch (e: Exception) { done(false, e.message ?: "failed") }
            }
        } catch (e: Exception) { done(false, e.message ?: "failed") }
    }

    /** Returns the vault key (base64) after fingerprint / screen lock. */
    fun unlock(a: Activity, done: (Boolean, String) -> Unit) {
        val iv = sp(a).getString("iv", null); val ct = sp(a).getString("ct", null)
        if (iv == null || ct == null) { done(false, "not set up"); return }
        val c = try {
            Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, Base64.decode(iv, Base64.NO_WRAP))) }
        } catch (e: KeyPermanentlyInvalidatedException) {
            disable(a); done(false, "invalidated"); return
        } catch (e: Exception) { done(false, e.message ?: "failed"); return }
        prompt(a, "Unlock vault", c) { ok, err ->
            if (ok == null) { done(false, err ?: "failed"); return@prompt }
            try { done(true, Base64.encodeToString(ok.doFinal(Base64.decode(ct, Base64.NO_WRAP)), Base64.NO_WRAP)) }
            catch (e: Exception) { done(false, e.message ?: "failed") }
        }
    }
}
