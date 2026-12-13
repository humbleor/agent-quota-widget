package io.agentquota.widget.widget

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import io.agentquota.widget.data.ProviderId
import io.agentquota.widget.data.QuotaParser
import io.agentquota.widget.data.QuotaRepository
import io.agentquota.widget.data.SecureStorage
import io.agentquota.widget.worker.QuotaSyncWorker
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import java.util.concurrent.ConcurrentHashMap

class AgentQuotaWidgetReceiver : AppWidgetProvider() {

    override fun onEnabled(context: Context) {
        super.onEnabled(context)
        QuotaSyncWorker.schedulePeriodic(context)
    }

    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        super.onDeleted(context, appWidgetIds)
        for (id in appWidgetIds) {
            activeJobs.remove(id)?.cancel()
        }
        AgentQuotaWidgetUpdater.clearWidgetState(context, appWidgetIds)
    }

    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray,
    ) {
        super.onUpdate(context, appWidgetManager, appWidgetIds)
        QuotaSyncWorker.schedulePeriodic(context)
        for (id in appWidgetIds) {
            AgentQuotaWidgetUpdater.updateFull(context, appWidgetManager, id)
        }
        if (SecureStorage.isConfigured(context)) {
            QuotaSyncWorker.enqueueImmediate(context)
        }
    }

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        val appWidgetId = intent.getIntExtra(
            AppWidgetManager.EXTRA_APPWIDGET_ID,
            AppWidgetManager.INVALID_APPWIDGET_ID,
        )
        if (appWidgetId == AppWidgetManager.INVALID_APPWIDGET_ID) return
        val manager = AppWidgetManager.getInstance(context)

        when (intent.action) {
            AgentQuotaWidgetUpdater.ACTION_CYCLE_PERIOD -> {
                val provider = ProviderId.fromKey(intent.getStringExtra(AgentQuotaWidgetUpdater.EXTRA_PROVIDER))
                    ?: return
                val snapshot = SecureStorage.getCachedSnapshot(context) ?: return
                val windows = snapshot.providers[provider]?.windows.orEmpty()
                if (windows.isEmpty()) return

                if (windows.size > 1) {
                    val current = AgentQuotaWidgetUpdater.getSelectedPeriod(context, appWidgetId, provider)
                    val next = QuotaParser.nextPeriodKey(windows, current)
                    if (next != null) {
                        AgentQuotaWidgetUpdater.setSelectedPeriod(context, appWidgetId, provider, next)
                    }
                }

                launchWidgetAction(appWidgetId) {
                    AgentQuotaWidgetUpdater.animateProviderSweep(
                        context.applicationContext,
                        manager,
                        appWidgetId,
                        provider,
                    )
                }
            }

            AgentQuotaWidgetUpdater.ACTION_TOGGLE_DEEPSEEK -> {
                AgentQuotaWidgetUpdater.toggleDeepSeekMasked(context, appWidgetId)
                AgentQuotaWidgetUpdater.updateDeepSeekPartial(context, manager, appWidgetId)
            }

            AgentQuotaWidgetUpdater.ACTION_REFRESH -> {
                launchWidgetAction(appWidgetId) {
                    val appContext = context.applicationContext
                    AgentQuotaWidgetUpdater.updateFooterPartial(appContext, manager, appWidgetId, "正在同步...")
                    QuotaRepository.fetchAndCache(appContext)
                    val allIds = manager.getAppWidgetIds(
                        ComponentName(appContext, AgentQuotaWidgetReceiver::class.java)
                    )
                    for (otherId in allIds) {
                        if (otherId != appWidgetId) {
                            AgentQuotaWidgetUpdater.updateFull(appContext, manager, otherId)
                        }
                    }
                    AgentQuotaWidgetUpdater.animateAllSweep(appContext, manager, appWidgetId)
                }
            }
        }
    }

    private fun launchWidgetAction(appWidgetId: Int, block: suspend () -> Unit) {
        val pendingResult = goAsync()
        activeJobs.remove(appWidgetId)?.cancel()
        val job = scope.launch {
            try {
                block()
            } finally {
                pendingResult.finish()
            }
        }
        activeJobs[appWidgetId] = job
    }

    companion object {
        private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        private val activeJobs = ConcurrentHashMap<Int, Job>()
    }
}
