package io.agentquota.widget.widget

import android.appwidget.AppWidgetManager
import android.content.Context
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import io.agentquota.widget.data.SecureStorage
import io.agentquota.widget.worker.QuotaSyncWorker

class AgentQuotaWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = AgentQuotaWidget()

    override fun onEnabled(context: Context) {
        super.onEnabled(context)
        QuotaSyncWorker.schedulePeriodic(context)
    }

    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray,
    ) {
        super.onUpdate(context, appWidgetManager, appWidgetIds)
        QuotaSyncWorker.schedulePeriodic(context)
        if (SecureStorage.isConfigured(context)) {
            QuotaSyncWorker.enqueueImmediate(context)
        }
    }
}
