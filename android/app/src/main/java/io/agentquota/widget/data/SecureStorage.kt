package io.agentquota.widget.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

object SecureStorage {
    private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
    private const val KEY_ALIAS = "agent_quota_aes_gcm_key_v1"
    private const val CIPHER_TRANSFORMATION = "AES/GCM/NoPadding"
    private const val GCM_TAG_BITS = 128

    private const val SECURE_PREFS = "agent_quota_secure_prefs"
    private const val CACHE_PREFS = "agent_quota_cache_prefs"

    private const val KEY_CLOUD_URL = "cloud_url_enc"
    private const val KEY_READ_TOKEN = "read_token_enc"
    private const val KEY_CACHED_SNAPSHOT = "cached_snapshot_json"
    private const val KEY_LAST_SYNC_OFFLINE = "last_sync_offline"
    private const val KEY_WIDGET_ANIM_ENABLED = "widget_anim_enabled"

    private fun getOrCreateKey(): SecretKey {
        val ks = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
        val existing = ks.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry
        if (existing != null) return existing.secretKey

        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
        val spec = KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        generator.init(spec)
        return generator.generateKey()
    }

    private fun encrypt(plainText: String): String {
        val cipher = Cipher.getInstance(CIPHER_TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val iv = cipher.iv
        val encrypted = cipher.doFinal(plainText.toByteArray(StandardCharsets.UTF_8))
        val ivB64 = Base64.encodeToString(iv, Base64.NO_WRAP)
        val dataB64 = Base64.encodeToString(encrypted, Base64.NO_WRAP)
        return "$ivB64:$dataB64"
    }

    private fun decrypt(payload: String?): String {
        if (payload.isNullOrBlank()) return ""
        return runCatching {
            val parts = payload.split(":")
            if (parts.size != 2) return ""
            val iv = Base64.decode(parts[0], Base64.NO_WRAP)
            val data = Base64.decode(parts[1], Base64.NO_WRAP)
            val cipher = Cipher.getInstance(CIPHER_TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(GCM_TAG_BITS, iv))
            String(cipher.doFinal(data), StandardCharsets.UTF_8)
        }.getOrDefault("")
    }

    fun saveCredentials(context: Context, cloudUrl: String, readToken: String) {
        val prefs = context.getSharedPreferences(SECURE_PREFS, Context.MODE_PRIVATE)
        prefs.edit()
            .putString(KEY_CLOUD_URL, encrypt(cloudUrl.trim()))
            .putString(KEY_READ_TOKEN, encrypt(readToken.trim()))
            .apply()
    }

    fun getCloudUrl(context: Context): String {
        val prefs = context.getSharedPreferences(SECURE_PREFS, Context.MODE_PRIVATE)
        return decrypt(prefs.getString(KEY_CLOUD_URL, null))
    }

    fun getReadToken(context: Context): String {
        val prefs = context.getSharedPreferences(SECURE_PREFS, Context.MODE_PRIVATE)
        return decrypt(prefs.getString(KEY_READ_TOKEN, null))
    }

    fun isConfigured(context: Context): Boolean {
        val url = QuotaParser.normalizeEndpoint(getCloudUrl(context))
        val token = getReadToken(context)
        return !url.isNullOrBlank() && token.isNotBlank()
    }

    fun saveCachedSnapshot(context: Context, rawJson: String, offline: Boolean) {
        val prefs = context.getSharedPreferences(CACHE_PREFS, Context.MODE_PRIVATE)
        prefs.edit()
            .putString(KEY_CACHED_SNAPSHOT, rawJson)
            .putBoolean(KEY_LAST_SYNC_OFFLINE, offline)
            .apply()
    }

    fun markOffline(context: Context) {
        val prefs = context.getSharedPreferences(CACHE_PREFS, Context.MODE_PRIVATE)
        prefs.edit().putBoolean(KEY_LAST_SYNC_OFFLINE, true).apply()
    }

    fun getCachedSnapshot(context: Context): QuotaSnapshot? {
        val prefs = context.getSharedPreferences(CACHE_PREFS, Context.MODE_PRIVATE)
        val raw = prefs.getString(KEY_CACHED_SNAPSHOT, null) ?: return null
        return QuotaParser.parse(raw)
    }

    fun isLastSyncOffline(context: Context): Boolean {
        val prefs = context.getSharedPreferences(CACHE_PREFS, Context.MODE_PRIVATE)
        return prefs.getBoolean(KEY_LAST_SYNC_OFFLINE, false)
    }

    fun isWidgetAnimationEnabled(context: Context): Boolean {
        val prefs = context.getSharedPreferences(CACHE_PREFS, Context.MODE_PRIVATE)
        return prefs.getBoolean(KEY_WIDGET_ANIM_ENABLED, true)
    }

    fun setWidgetAnimationEnabled(context: Context, enabled: Boolean) {
        val prefs = context.getSharedPreferences(CACHE_PREFS, Context.MODE_PRIVATE)
        prefs.edit().putBoolean(KEY_WIDGET_ANIM_ENABLED, enabled).apply()
    }
}
