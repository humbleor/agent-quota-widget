package io.agentquota.widget.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews
import io.agentquota.widget.R
import io.agentquota.widget.data.ProviderId
import io.agentquota.widget.data.QuotaParser
import io.agentquota.widget.data.QuotaSnapshot
import io.agentquota.widget.data.SecureStorage
import io.agentquota.widget.ui.MainActivity
import io.agentquota.widget.ui.RingRenderer
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay

object AgentQuotaWidgetUpdater {
    const val ACTION_CYCLE_PERIOD = "io.agentquota.widget.ACTION_CYCLE_PERIOD"
    const val ACTION_TOGGLE_DEEPSEEK = "io.agentquota.widget.ACTION_TOGGLE_DEEPSEEK"
    const val ACTION_REFRESH = "io.agentquota.widget.ACTION_REFRESH"
    const val EXTRA_PROVIDER = "extra_provider"

    private const val STATE_PREFS = "agent_quota_widget_ui_state"
    private const val COLOR_NOTE_NORMAL = 0xFFA1AEC7.toInt()
    private const val COLOR_NOTE_STALE = 0xFFF6B777.toInt()

    private data class ProviderViews(
        val colId: Int,
        val ringId: Int,
        val valueId: Int,
        val labelId: Int,
        val noteId: Int,
    )

    private fun viewsFor(provider: ProviderId) = when (provider) {
        ProviderId.CODEX -> ProviderViews(
            R.id.col_codex, R.id.ring_codex, R.id.value_codex, R.id.label_codex, R.id.note_codex
        )
        ProviderId.GEMINI -> ProviderViews(
            R.id.col_gemini, R.id.ring_gemini, R.id.value_gemini, R.id.label_gemini, R.id.note_gemini
        )
        ProviderId.DEEPSEEK -> ProviderViews(
            R.id.col_deepseek, R.id.ring_deepseek, R.id.value_deepseek, R.id.label_deepseek, R.id.note_deepseek
        )
        ProviderId.GROK -> ProviderViews(
            R.id.col_grok, R.id.ring_grok, R.id.value_grok, R.id.label_grok, R.id.note_grok
        )
    }

    private fun prefs(context: Context) =
        context.getSharedPreferences(STATE_PREFS, Context.MODE_PRIVATE)

    fun getSelectedPeriod(context: Context, appWidgetId: Int, provider: ProviderId): String? =
        prefs(context).getString("period_${appWidgetId}_${provider.key}", null)

    fun setSelectedPeriod(context: Context, appWidgetId: Int, provider: ProviderId, periodKey: String) {
        prefs(context).edit().putString("period_${appWidgetId}_${provider.key}", periodKey).apply()
    }

    fun isDeepSeekMasked(context: Context, appWidgetId: Int): Boolean =
        prefs(context).getBoolean("masked_$appWidgetId", false)

    fun toggleDeepSeekMasked(context: Context, appWidgetId: Int): Boolean {
        val next = !isDeepSeekMasked(context, appWidgetId)
        prefs(context).edit().putBoolean("masked_$appWidgetId", next).apply()
        return next
    }

    private fun isLayoutInitialized(context: Context, appWidgetId: Int): Boolean =
        prefs(context).getBoolean("layout_v2_$appWidgetId", false)

    private fun markLayoutInitialized(context: Context, appWidgetId: Int) {
        prefs(context).edit().putBoolean("layout_v2_$appWidgetId", true).apply()
    }

    fun clearWidgetState(context: Context, appWidgetIds: IntArray) {
        val editor = prefs(context).edit()
        for (id in appWidgetIds) {
            editor.remove("masked_$id")
            editor.remove("layout_v2_$id")
            for (provider in ProviderId.entries) {
                editor.remove("period_${id}_${provider.key}")
            }
        }
        editor.apply()
    }

    fun updateAll(context: Context) {
        val manager = AppWidgetManager.getInstance(context)
        val component = ComponentName(context, AgentQuotaWidgetReceiver::class.java)
        val ids = manager.getAppWidgetIds(component)
        for (id in ids) {
            updateFull(context, manager, id)
        }
    }

    fun updateFull(
        context: Context,
        manager: AppWidgetManager,
        appWidgetId: Int,
        initialAnimProvider: ProviderId? = null,
        initialAnimAll: Boolean = false,
        footerOverride: String? = null,
    ) {
        val snapshot = SecureStorage.getCachedSnapshot(context)
        val offline = SecureStorage.isLastSyncOffline(context)
        val configured = SecureStorage.isConfigured(context)
        val nowMs = System.currentTimeMillis()
        val views = RemoteViews(context.packageName, R.layout.widget_agent_quota)

        for (provider in ProviderId.entries) {
            val factor = if (initialAnimAll || initialAnimProvider == provider) 0f else 1f
            bindProvider(context, views, appWidgetId, provider, snapshot, nowMs, factor)
            bindProviderClick(context, views, appWidgetId, provider)
        }

        bindFooter(context, views, appWidgetId, snapshot, offline, configured, nowMs, footerOverride)
        manager.updateAppWidget(appWidgetId, views)
        markLayoutInitialized(context, appWidgetId)
    }

    fun updateDeepSeekPartial(context: Context, manager: AppWidgetManager, appWidgetId: Int) {
        if (!isLayoutInitialized(context, appWidgetId)) {
            updateFull(context, manager, appWidgetId)
            return
        }
        val snapshot = SecureStorage.getCachedSnapshot(context)
        val nowMs = System.currentTimeMillis()
        val partial = RemoteViews(context.packageName, R.layout.widget_agent_quota)
        bindProvider(context, partial, appWidgetId, ProviderId.DEEPSEEK, snapshot, nowMs, 1f, includeRing = false)
        manager.partiallyUpdateAppWidget(appWidgetId, partial)
    }

    fun updateFooterPartial(context: Context, manager: AppWidgetManager, appWidgetId: Int, text: String) {
        if (!isLayoutInitialized(context, appWidgetId)) return
        val partial = RemoteViews(context.packageName, R.layout.widget_agent_quota)
        partial.setTextViewText(R.id.footer_text, text)
        manager.partiallyUpdateAppWidget(appWidgetId, partial)
    }

    suspend fun animateProviderSweep(
        context: Context,
        manager: AppWidgetManager,
        appWidgetId: Int,
        provider: ProviderId,
    ) {
        val snapshot = SecureStorage.getCachedSnapshot(context)
        val nowMs = System.currentTimeMillis()
        val animEnabled = SecureStorage.isWidgetAnimationEnabled(context)

        if (!isLayoutInitialized(context, appWidgetId)) {
            updateFull(context, manager, appWidgetId, initialAnimProvider = if (animEnabled) provider else null)
            if (!animEnabled) return
        } else {
            val first = RemoteViews(context.packageName, R.layout.widget_agent_quota)
            bindProvider(context, first, appWidgetId, provider, snapshot, nowMs, if (animEnabled) 0f else 1f)
            manager.partiallyUpdateAppWidget(appWidgetId, first)
            if (!animEnabled) return
        }

        val percent = QuotaParser.selectWindow(
            snapshot?.providers?.get(provider)?.windows.orEmpty(),
            getSelectedPeriod(context, appWidgetId, provider),
        )?.remaining ?: return

        val ids = viewsFor(provider)
        var finished = false
        var cancelled = false
        try {
            val frames = QuotaParser.WIDGET_SWEEP_FRAMES
            for (i in 1 until frames.size) {
                delay(36L)
                val shown = QuotaParser.easedProgress(percent, frames[i]) ?: percent
                val partial = RemoteViews(context.packageName, R.layout.widget_agent_quota)
                partial.setImageViewBitmap(ids.ringId, RingRenderer.render(context, provider, shown))
                partial.setTextViewText(ids.valueId, QuotaParser.formatPercent(shown))
                manager.partiallyUpdateAppWidget(appWidgetId, partial)
            }
            finished = true
        } catch (e: CancellationException) {
            cancelled = true
            throw e
        } finally {
            if (!finished && !cancelled) {
                val settle = RemoteViews(context.packageName, R.layout.widget_agent_quota)
                settle.setImageViewBitmap(ids.ringId, RingRenderer.render(context, provider, percent))
                settle.setTextViewText(ids.valueId, QuotaParser.formatPercent(percent))
                manager.partiallyUpdateAppWidget(appWidgetId, settle)
            }
        }
    }

    suspend fun animateAllSweep(
        context: Context,
        manager: AppWidgetManager,
        appWidgetId: Int,
    ) {
        val snapshot = SecureStorage.getCachedSnapshot(context)
        val offline = SecureStorage.isLastSyncOffline(context)
        val configured = SecureStorage.isConfigured(context)
        val nowMs = System.currentTimeMillis()
        val animEnabled = SecureStorage.isWidgetAnimationEnabled(context)

        if (!isLayoutInitialized(context, appWidgetId)) {
            updateFull(context, manager, appWidgetId, initialAnimAll = animEnabled)
            if (!animEnabled) return
        } else {
            val first = RemoteViews(context.packageName, R.layout.widget_agent_quota)
            for (provider in ProviderId.entries) {
                val factor = if (animEnabled && provider != ProviderId.DEEPSEEK) 0f else 1f
                bindProvider(context, first, appWidgetId, provider, snapshot, nowMs, factor)
            }
            bindFooter(context, first, appWidgetId, snapshot, offline, configured, nowMs, null, includeClick = false)
            manager.partiallyUpdateAppWidget(appWidgetId, first)
            if (!animEnabled) return
        }

        val targets = listOf(ProviderId.CODEX, ProviderId.GEMINI, ProviderId.GROK).mapNotNull { provider ->
            val pct = QuotaParser.selectWindow(
                snapshot?.providers?.get(provider)?.windows.orEmpty(),
                getSelectedPeriod(context, appWidgetId, provider),
            )?.remaining
            if (pct != null) provider to pct else null
        }
        if (targets.isEmpty()) return

        var finished = false
        var cancelled = false
        try {
            val frames = QuotaParser.WIDGET_SWEEP_FRAMES
            for (i in 1 until frames.size) {
                delay(40L)
                val partial = RemoteViews(context.packageName, R.layout.widget_agent_quota)
                for ((provider, pct) in targets) {
                    val shown = QuotaParser.easedProgress(pct, frames[i]) ?: pct
                    val ids = viewsFor(provider)
                    partial.setImageViewBitmap(ids.ringId, RingRenderer.render(context, provider, shown))
                    partial.setTextViewText(ids.valueId, QuotaParser.formatPercent(shown))
                }
                manager.partiallyUpdateAppWidget(appWidgetId, partial)
            }
            finished = true
        } catch (e: CancellationException) {
            cancelled = true
            throw e
        } finally {
            if (!finished && !cancelled) {
                val settle = RemoteViews(context.packageName, R.layout.widget_agent_quota)
                for ((provider, pct) in targets) {
                    val ids = viewsFor(provider)
                    settle.setImageViewBitmap(ids.ringId, RingRenderer.render(context, provider, pct))
                    settle.setTextViewText(ids.valueId, QuotaParser.formatPercent(pct))
                }
                manager.partiallyUpdateAppWidget(appWidgetId, settle)
            }
        }
    }

    private fun bindProvider(
        context: Context,
        views: RemoteViews,
        appWidgetId: Int,
        provider: ProviderId,
        snapshot: QuotaSnapshot?,
        nowMs: Long,
        animFactor: Float,
        includeRing: Boolean = true,
    ) {
        val ids = viewsFor(provider)
        val data = snapshot?.providers?.get(provider)
        val windows = data?.windows.orEmpty()
        val window = QuotaParser.selectWindow(windows, getSelectedPeriod(context, appWidgetId, provider))
        val percent = window?.remaining
        val displayPercent = if (percent != null) QuotaParser.easedProgress(percent, animFactor) else null
        val balance = if (provider == ProviderId.DEEPSEEK) data?.balance else null
        val masked = provider == ProviderId.DEEPSEEK && balance != null && isDeepSeekMasked(context, appWidgetId)
        val stale = QuotaParser.isStale(data, nowMs)

        val valueText = when {
            balance != null -> if (masked) QuotaParser.maskBalance(balance) else balance
            displayPercent != null -> QuotaParser.formatPercent(displayPercent)
            else -> "—"
        }
        val titleText = if (window != null) "${provider.displayName} ${window.period.label}" else provider.displayName
        val resetText = QuotaParser.formatReset(window?.resetsAtMs, nowMs)
        val noteText = when {
            resetText == "待更新" -> resetText
            stale -> {
                val readAt = data?.readAtMs
                if (readAt != null) "旧 · ${QuotaParser.formatAge(nowMs - readAt)}" else "旧数据"
            }
            provider == ProviderId.DEEPSEEK && balance != null -> if (masked) "已隐藏" else "API 余额"
            resetText.isNotEmpty() -> resetText
            percent != null -> "—"
            else -> "暂无数据"
        }

        if (includeRing) {
            views.setImageViewBitmap(ids.ringId, RingRenderer.render(context, provider, displayPercent))
        }
        views.setTextViewText(ids.valueId, valueText)
        views.setTextViewText(ids.labelId, titleText)
        views.setTextViewText(ids.noteId, noteText)
        views.setTextColor(ids.noteId, if (stale) COLOR_NOTE_STALE else COLOR_NOTE_NORMAL)
    }

    private fun bindProviderClick(
        context: Context,
        views: RemoteViews,
        appWidgetId: Int,
        provider: ProviderId,
    ) {
        val ids = viewsFor(provider)
        val intent = Intent(context, AgentQuotaWidgetReceiver::class.java).apply {
            action = if (provider == ProviderId.DEEPSEEK) ACTION_TOGGLE_DEEPSEEK else ACTION_CYCLE_PERIOD
            putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
            putExtra(EXTRA_PROVIDER, provider.key)
        }
        val requestCode = appWidgetId * 10 + provider.ordinal
        val pending = PendingIntent.getBroadcast(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        views.setOnClickPendingIntent(ids.colId, pending)
    }

    private fun bindFooter(
        context: Context,
        views: RemoteViews,
        appWidgetId: Int,
        snapshot: QuotaSnapshot?,
        offline: Boolean,
        configured: Boolean,
        nowMs: Long,
        overrideText: String?,
        includeClick: Boolean = true,
    ) {
        val footerText = overrideText ?: when {
            !configured -> "点击配置 Cloudflare 网址与读取密码"
            snapshot != null -> {
                val prefix = if (offline) "缓存快照 · " else "云端同步 · "
                prefix + QuotaParser.formatAge(nowMs - snapshot.generatedAtMs)
            }
            else -> "点击刷新或检查云端配置"
        }
        views.setTextViewText(R.id.footer_text, footerText)

        if (includeClick) {
            val pending = if (configured) {
                val intent = Intent(context, AgentQuotaWidgetReceiver::class.java).apply {
                    action = ACTION_REFRESH
                    putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
                }
                PendingIntent.getBroadcast(
                    context,
                    appWidgetId * 10 + 9,
                    intent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                )
            } else {
                val intent = Intent(context, MainActivity::class.java).apply {
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
                }
                PendingIntent.getActivity(
                    context,
                    appWidgetId * 10 + 9,
                    intent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                )
            }
            views.setOnClickPendingIntent(R.id.footer_text, pending)
        }
    }
}
