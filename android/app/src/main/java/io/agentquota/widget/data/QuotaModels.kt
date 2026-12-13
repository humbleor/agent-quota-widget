package io.agentquota.widget.data

import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.time.Instant
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.roundToInt

enum class ProviderId(
    val key: String,
    val displayName: String,
    val accentColorInt: Int,
) {
    CODEX("codex", "Codex", 0xFF5BD7B1.toInt()),
    GEMINI("gemini", "Gemini", 0xFF7BA9FA.toInt()),
    DEEPSEEK("deepseek", "DeepSeek", 0xFFB6A5FA.toInt()),
    GROK("grok", "Grok", 0xFFF6B777.toInt()),
    ;

    companion object {
        fun fromKey(key: String?): ProviderId? = entries.firstOrNull { it.key == key }
    }
}

enum class Period(
    val key: String,
    val label: String,
) {
    FIVE_HOUR("five_hour", "5h"),
    DAILY("daily", "1天"),
    WEEKLY("weekly", "7天"),
    MONTHLY("monthly", "月"),
    ;

    companion object {
        fun fromKey(key: String?): Period? = entries.firstOrNull { it.key == key }
    }
}

data class QuotaWindow(
    val period: Period,
    val remaining: Double,
    val resetsAtMs: Long?,
)

data class ProviderQuota(
    val status: String,
    val readAtMs: Long?,
    val windows: List<QuotaWindow>,
    val balance: String?,
)

data class QuotaSnapshot(
    val generatedAtMs: Long,
    val rawJson: String,
    val providers: Map<ProviderId, ProviderQuota>,
)

object QuotaParser {
    private val balanceRegex = Regex(
        "^(?:[¥￥\$]\\s*-?\\d+(?:,\\d{3})*(?:\\.\\d{1,8})?|-?\\d+(?:,\\d{3})*(?:\\.\\d{1,8})?\\s*(?:CNY|USD))\$"
    )
    private val prefixCurrencyRegex = Regex("^([¥￥\$])")
    private val suffixCurrencyRegex = Regex("\\s*(CNY|USD)\$", RegexOption.IGNORE_CASE)

    fun parseIsoMs(value: String?): Long? {
        if (value.isNullOrBlank()) return null
        return runCatching { Instant.parse(value.trim()).toEpochMilli() }.getOrNull()
    }

    fun normalizeEndpoint(rawUrl: String): String? {
        val trimmed = rawUrl.trim()
        if (trimmed.isEmpty()) return null
        val uri = runCatching { URI(trimmed) }.getOrNull() ?: return null
        val scheme = uri.scheme?.lowercase() ?: return null
        val host = uri.host ?: return null
        val isLocal = host.equals("127.0.0.1", ignoreCase = true) || host.equals("localhost", ignoreCase = true)
        if (scheme != "https" && !(scheme == "http" && isLocal)) return null

        val portPart = if (uri.port > 0) ":${uri.port}" else ""
        val rawPath = (uri.rawPath ?: "").trimEnd('/')
        val normalizedPath = when {
            rawPath.isEmpty() || rawPath == "/agent-quota.json" -> "/quota"
            rawPath.endsWith("/quota") -> rawPath
            else -> "$rawPath/quota"
        }
        return "$scheme://$host$portPart$normalizedPath"
    }

    fun parse(raw: String): QuotaSnapshot? {
        val root = runCatching { JSONObject(raw) }.getOrNull() ?: return null
        if (root.optInt("version", -1) != 1) return null
        val generatedAtMs = parseIsoMs(root.optString("generatedAt", "")) ?: return null
        val providersObj = root.optJSONObject("providers") ?: return null

        val map = LinkedHashMap<ProviderId, ProviderQuota>()
        for (provider in ProviderId.entries) {
            val item = providersObj.optJSONObject(provider.key)
            if (item == null) {
                map[provider] = ProviderQuota("unavailable", null, emptyList(), null)
                continue
            }
            val status = item.optString("status", "unavailable")
            val readAtMs = parseIsoMs(item.optString("readAt", ""))
            if (provider == ProviderId.DEEPSEEK) {
                val rawBalance = item.optString("balance", "").trim()
                val validBalance = rawBalance.takeIf { balanceRegex.matches(it) }
                map[provider] = ProviderQuota(
                    status = if (validBalance != null) status else "unavailable",
                    readAtMs = if (validBalance != null) readAtMs else null,
                    windows = emptyList(),
                    balance = validBalance,
                )
            } else {
                val windows = parseWindows(item.optJSONArray("windows"))
                map[provider] = ProviderQuota(
                    status = if (windows.isNotEmpty()) status else "unavailable",
                    readAtMs = if (windows.isNotEmpty()) readAtMs else null,
                    windows = windows,
                    balance = null,
                )
            }
        }
        return QuotaSnapshot(generatedAtMs = generatedAtMs, rawJson = raw, providers = map)
    }

    private fun parseWindows(array: JSONArray?): List<QuotaWindow> {
        if (array == null) return emptyList()
        val dedup = LinkedHashMap<Period, QuotaWindow>()
        for (i in 0 until array.length()) {
            val obj = array.optJSONObject(i) ?: continue
            val period = Period.fromKey(obj.optString("period", "")) ?: continue
            if (!obj.has("remaining") || obj.isNull("remaining")) continue
            val remaining = obj.optDouble("remaining", Double.NaN)
            if (!remaining.isFinite() || remaining < 0.0 || remaining > 100.0) continue
            val resetsAtMs = parseIsoMs(obj.optString("resetsAt", ""))
            dedup[period] = QuotaWindow(period = period, remaining = remaining, resetsAtMs = resetsAtMs)
        }
        return dedup.values.sortedBy { it.period.ordinal }
    }

    fun selectWindow(windows: List<QuotaWindow>, preferredPeriodKey: String?): QuotaWindow? {
        if (windows.isEmpty()) return null
        val preferred = Period.fromKey(preferredPeriodKey)
        return windows.firstOrNull { it.period == preferred } ?: windows.first()
    }

    fun nextPeriodKey(windows: List<QuotaWindow>, currentPeriodKey: String?): String? {
        if (windows.size <= 1) return windows.firstOrNull()?.period?.key
        val current = Period.fromKey(currentPeriodKey) ?: windows.first().period
        val idx = windows.indexOfFirst { it.period == current }
        val nextIdx = if (idx >= 0) (idx + 1) % windows.size else 1 % windows.size
        return windows[nextIdx].period.key
    }

    fun maskBalance(balance: String): String {
        val trimmed = balance.trim()
        val prefix = prefixCurrencyRegex.find(trimmed)?.groupValues?.get(1)
        if (prefix != null) return "${prefix}••••"
        val suffix = suffixCurrencyRegex.find(trimmed)?.groupValues?.get(1)
        if (suffix != null) return "•••• ${suffix.uppercase()}"
        return "••••"
    }

    val WIDGET_SWEEP_FRAMES = listOf(0.0f, 0.14f, 0.30f, 0.48f, 0.64f, 0.78f, 0.88f, 0.95f, 0.99f, 1.0f)

    fun easedProgress(targetPercent: Double?, factor: Float): Double? {
        if (targetPercent == null || !targetPercent.isFinite()) return null
        val clamped = factor.coerceIn(0f, 1f)
        if (clamped >= 1f) return targetPercent
        if (clamped <= 0f) return 0.0
        return (targetPercent * clamped.toDouble()).coerceIn(0.0, 100.0)
    }

    fun formatPercent(percent: Double): String {
        return if (percent > 0.0 && percent < 1.0) "<1%" else "${percent.roundToInt()}%"
    }

    fun isStale(quota: ProviderQuota?, nowMs: Long): Boolean {
        if (quota == null) return false
        if (quota.status == "stale") return true
        val readAt = quota.readAtMs ?: return false
        return nowMs - readAt > 45 * 60_000L
    }

    fun formatAge(ageMs: Long): String {
        val minutes = max(0L, floor(ageMs / 60_000.0).toLong())
        return when {
            minutes < 1L -> "刚刚"
            minutes < 60L -> "${minutes}分前"
            minutes < 1440L -> "${minutes / 60L}时前"
            else -> "${minutes / 1440L}天前"
        }
    }

    fun formatReset(resetsAtMs: Long?, nowMs: Long): String {
        if (resetsAtMs == null) return ""
        val left = resetsAtMs - nowMs
        if (left <= 0L) return "待更新"
        val mins = ceil(left / 60_000.0).toLong()
        return when {
            mins >= 1440L -> "${mins / 1440L}天后"
            mins >= 60L -> "${mins / 60L}时${mins % 60L}分"
            else -> "${mins}分后"
        }
    }
}
