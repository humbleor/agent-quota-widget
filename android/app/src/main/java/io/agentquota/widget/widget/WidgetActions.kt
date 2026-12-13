package io.agentquota.widget.widget

import android.content.Context
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.floatPreferencesKey
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.glance.GlanceId
import androidx.glance.action.ActionParameters
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.state.updateAppWidgetState
import androidx.glance.appwidget.updateAll
import io.agentquota.widget.data.ProviderId
import io.agentquota.widget.data.QuotaParser
import io.agentquota.widget.data.QuotaRepository
import io.agentquota.widget.data.SecureStorage
import kotlinx.coroutines.delay

object WidgetPrefsKeys {
    val PERIOD_CODEX = stringPreferencesKey("period_codex")
    val PERIOD_GEMINI = stringPreferencesKey("period_gemini")
    val PERIOD_GROK = stringPreferencesKey("period_grok")
    val DEEPSEEK_MASKED = booleanPreferencesKey("deepseek_masked")
    val SYNC_TICK = longPreferencesKey("sync_tick")
    val ANIM_TARGET = stringPreferencesKey("anim_target")
    val ANIM_FACTOR = floatPreferencesKey("anim_factor")

    fun periodKeyFor(provider: ProviderId) = when (provider) {
        ProviderId.CODEX -> PERIOD_CODEX
        ProviderId.GEMINI -> PERIOD_GEMINI
        ProviderId.GROK -> PERIOD_GROK
        ProviderId.DEEPSEEK -> null
    }
}

private suspend fun runSweepAnimation(
    context: Context,
    glanceId: GlanceId,
    target: String,
) {
    if (!SecureStorage.isWidgetAnimationEnabled(context)) {
        updateAppWidgetState(context, glanceId) { prefs ->
            prefs[WidgetPrefsKeys.ANIM_TARGET] = ""
            prefs[WidgetPrefsKeys.ANIM_FACTOR] = 1f
        }
        AgentQuotaWidget().update(context, glanceId)
        return
    }

    var completed = false
    try {
        val frames = QuotaParser.WIDGET_SWEEP_FRAMES
        for ((index, factor) in frames.withIndex()) {
            val isLast = index == frames.lastIndex
            updateAppWidgetState(context, glanceId) { prefs ->
                prefs[WidgetPrefsKeys.ANIM_TARGET] = if (isLast) "" else target
                prefs[WidgetPrefsKeys.ANIM_FACTOR] = factor
            }
            AgentQuotaWidget().update(context, glanceId)
            if (!isLast) {
                delay(65L)
            }
        }
        completed = true
    } finally {
        if (!completed) {
            updateAppWidgetState(context, glanceId) { prefs ->
                prefs[WidgetPrefsKeys.ANIM_TARGET] = ""
                prefs[WidgetPrefsKeys.ANIM_FACTOR] = 1f
            }
            AgentQuotaWidget().update(context, glanceId)
        }
    }
}

class CyclePeriodAction : ActionCallback {
    companion object {
        val PROVIDER_KEY = ActionParameters.Key<String>("provider")
    }

    override suspend fun onAction(
        context: Context,
        glanceId: GlanceId,
        parameters: ActionParameters,
    ) {
        val provider = ProviderId.fromKey(parameters[PROVIDER_KEY]) ?: return
        val prefKey = WidgetPrefsKeys.periodKeyFor(provider) ?: return
        val snapshot = SecureStorage.getCachedSnapshot(context) ?: return
        val windows = snapshot.providers[provider]?.windows.orEmpty()
        if (windows.isEmpty()) return

        if (windows.size > 1) {
            updateAppWidgetState(context, glanceId) { prefs ->
                val current = prefs[prefKey]
                val next = QuotaParser.nextPeriodKey(windows, current)
                if (next != null) {
                    prefs[prefKey] = next
                }
            }
        }
        runSweepAnimation(context, glanceId, provider.key)
    }
}

class ToggleDeepSeekMaskAction : ActionCallback {
    override suspend fun onAction(
        context: Context,
        glanceId: GlanceId,
        parameters: ActionParameters,
    ) {
        updateAppWidgetState(context, glanceId) { prefs ->
            val current = prefs[WidgetPrefsKeys.DEEPSEEK_MASKED] ?: false
            prefs[WidgetPrefsKeys.DEEPSEEK_MASKED] = !current
            prefs[WidgetPrefsKeys.ANIM_TARGET] = ""
            prefs[WidgetPrefsKeys.ANIM_FACTOR] = 1f
        }
        AgentQuotaWidget().update(context, glanceId)
    }
}

class RefreshQuotaAction : ActionCallback {
    override suspend fun onAction(
        context: Context,
        glanceId: GlanceId,
        parameters: ActionParameters,
    ) {
        QuotaRepository.fetchAndCache(context)
        val now = System.currentTimeMillis()
        val manager = GlanceAppWidgetManager(context)
        val ids = manager.getGlanceIds(AgentQuotaWidget::class.java)
        for (id in ids) {
            updateAppWidgetState(context, id) { prefs ->
                prefs[WidgetPrefsKeys.SYNC_TICK] = now
                if (id != glanceId) {
                    prefs[WidgetPrefsKeys.ANIM_TARGET] = ""
                    prefs[WidgetPrefsKeys.ANIM_FACTOR] = 1f
                }
            }
            if (id != glanceId) {
                AgentQuotaWidget().update(context, id)
            }
        }
        runSweepAnimation(context, glanceId, "all")
    }

    companion object {
        suspend fun notifyAllWidgets(context: Context) {
            val now = System.currentTimeMillis()
            val manager = GlanceAppWidgetManager(context)
            val ids = manager.getGlanceIds(AgentQuotaWidget::class.java)
            for (id in ids) {
                updateAppWidgetState(context, id) { prefs ->
                    prefs[WidgetPrefsKeys.SYNC_TICK] = now
                    prefs[WidgetPrefsKeys.ANIM_TARGET] = ""
                    prefs[WidgetPrefsKeys.ANIM_FACTOR] = 1f
                }
            }
            AgentQuotaWidget().updateAll(context)
        }
    }
}
