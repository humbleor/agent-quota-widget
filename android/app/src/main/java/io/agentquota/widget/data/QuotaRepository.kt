package io.agentquota.widget.data

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets

sealed interface SyncResult {
    data class Success(val snapshot: QuotaSnapshot) : SyncResult
    data class Failure(val message: String, val cached: QuotaSnapshot?) : SyncResult
}

object QuotaRepository {
    private const val MAX_RESPONSE_BYTES = 32 * 1024
    private const val TIMEOUT_MS = 10_000

    suspend fun fetchAndCache(context: Context): SyncResult = withContext(Dispatchers.IO) {
        val cached = SecureStorage.getCachedSnapshot(context)
        val rawUrl = SecureStorage.getCloudUrl(context)
        val token = SecureStorage.getReadToken(context)
        val endpoint = QuotaParser.normalizeEndpoint(rawUrl)

        if (endpoint == null || token.isBlank()) {
            return@withContext SyncResult.Failure("请先填写 Cloudflare 网址和读取密码", cached)
        }

        var conn: HttpURLConnection? = null
        try {
            conn = (URL(endpoint).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = TIMEOUT_MS
                readTimeout = TIMEOUT_MS
                instanceFollowRedirects = false
                setRequestProperty("Authorization", "Bearer $token")
                setRequestProperty("Accept", "application/json")
            }

            val code = conn.responseCode
            if (code == 401 || code == 403) {
                SecureStorage.markOffline(context)
                return@withContext SyncResult.Failure("读取密码不正确（HTTP $code），请确认填写的是 READ_TOKEN", cached)
            }
            if (code == 404) {
                SecureStorage.markOffline(context)
                return@withContext SyncResult.Failure("云端尚无快照（HTTP 404），请先在电脑端执行一次同步", cached)
            }
            if (code !in 200..299) {
                SecureStorage.markOffline(context)
                return@withContext SyncResult.Failure("云端返回异常状态（HTTP $code）", cached)
            }

            val body = readLimited(conn.inputStream, MAX_RESPONSE_BYTES)
                ?: return@withContext SyncResult.Failure("云端响应体积超出限制", cached)

            val fresh = QuotaParser.parse(body)
                ?: return@withContext SyncResult.Failure("云端返回的快照格式无效", cached)

            if (cached != null && cached.generatedAtMs > fresh.generatedAtMs) {
                SecureStorage.markOffline(context)
                return@withContext SyncResult.Success(cached)
            }

            SecureStorage.saveCachedSnapshot(context, fresh.rawJson, offline = false)
            SyncResult.Success(fresh)
        } catch (_: Exception) {
            SecureStorage.markOffline(context)
            SyncResult.Failure("无法连接云端，请检查网络或 Cloudflare 网址", cached)
        } finally {
            conn?.disconnect()
        }
    }

    private fun readLimited(input: java.io.InputStream, limit: Int): String? {
        input.use { stream ->
            val out = ByteArrayOutputStream()
            val buf = ByteArray(4096)
            var total = 0
            while (true) {
                val read = stream.read(buf)
                if (read < 0) break
                total += read
                if (total > limit) return null
                out.write(buf, 0, read)
            }
            return out.toString(StandardCharsets.UTF_8.name())
        }
    }
}
