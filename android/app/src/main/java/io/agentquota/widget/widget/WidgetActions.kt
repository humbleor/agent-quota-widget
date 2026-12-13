package io.agentquota.widget.widget

import android.content.Context
import androidx.datastore.preferences.core.booleanPreferencesKey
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

object WidgetPrefsKeys {
    val PERIOD_CODEX = stringPreferencesKey("period_codex")
    val PERIOD_GEMINI = stringPreferencesKey("period_gemini")
    val PERIOD_GROK = stringPreferencesKey("period_grok")
    val DEEPSEEK_MASKED = booleanPreferencesKey("deepseek_masked")
    val SYNC_TICK = longPreferencesKey("sync_tick")

    fun periodKeyFor(provider: ProviderId) = when (provider) {
        ProviderId.CODEX -> PERIOD_CODEX
        ProviderId.GEMINI -> PERIOD_GEMINI
        ProviderId.GROK -> PERIOD_GROK
        ProviderId.DEEPSEEK -> null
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
        if (windows.size <= 1) return

        updateAppWidgetState(context, glanceId) { prefs ->
            val current = prefs[prefKey]
            val next = QuotaParser.nextPeriodKey(windows, current)
            if (next != null) {
                prefs[prefKey] = next
            }
        }
        AgentQuotaWidget().update(context, glanceId)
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
        notifyAllWidgets(context)
    }

    companion object {
        suspend fun notifyAllWidgets(context: Context) {
            val now = System.currentTimeMillis()
            val manager = GlanceAppWidgetManager(context)
            val ids = manager.getGlanceIds(AgentQuotaWidget::class.java)
            for (id in ids) {
                updateAppWidgetState(context, id) { prefs ->
                    prefs[WidgetPrefsKeys.SYNC_TICK] = now
                }
            }
            AgentQuotaWidget().updateAll(context)
        }
    }
}
