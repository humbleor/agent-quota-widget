package io.agentquota.widget.widget

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.datastore.preferences.core.Preferences
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.LocalContext
import androidx.glance.action.actionParametersOf
import androidx.glance.action.actionStartActivity
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.currentState
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.ContentScale
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.state.PreferencesGlanceStateDefinition
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextAlign
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider
import io.agentquota.widget.R
import io.agentquota.widget.data.ProviderId
import io.agentquota.widget.data.QuotaParser
import io.agentquota.widget.data.QuotaSnapshot
import io.agentquota.widget.data.SecureStorage
import io.agentquota.widget.ui.MainActivity
import io.agentquota.widget.ui.RingRenderer

class AgentQuotaWidget : GlanceAppWidget() {
    override val stateDefinition = PreferencesGlanceStateDefinition

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        provideContent {
            val prefs = currentState<Preferences>()
            // Read sync tick so Glance observes updates after background or manual refresh
            @Suppress("UNUSED_VARIABLE")
            val syncTick = prefs[WidgetPrefsKeys.SYNC_TICK] ?: 0L

            val snapshot = SecureStorage.getCachedSnapshot(context)
            val offline = SecureStorage.isLastSyncOffline(context)
            val configured = SecureStorage.isConfigured(context)
            val deepSeekMasked = prefs[WidgetPrefsKeys.DEEPSEEK_MASKED] ?: false
            val animTarget = prefs[WidgetPrefsKeys.ANIM_TARGET] ?: ""
            val animFactor = prefs[WidgetPrefsKeys.ANIM_FACTOR] ?: 1f

            QuotaWidgetContent(
                snapshot = snapshot,
                offline = offline,
                configured = configured,
                deepSeekMasked = deepSeekMasked,
                animTarget = animTarget,
                animFactor = animFactor,
                selectedPeriods = mapOf(
                    ProviderId.CODEX to prefs[WidgetPrefsKeys.PERIOD_CODEX],
                    ProviderId.GEMINI to prefs[WidgetPrefsKeys.PERIOD_GEMINI],
                    ProviderId.GROK to prefs[WidgetPrefsKeys.PERIOD_GROK],
                ),
            )
        }
    }
}

@Composable
private fun QuotaWidgetContent(
    snapshot: QuotaSnapshot?,
    offline: Boolean,
    configured: Boolean,
    deepSeekMasked: Boolean,
    animTarget: String,
    animFactor: Float,
    selectedPeriods: Map<ProviderId, String?>,
) {
    val context = LocalContext.current
    val nowMs = System.currentTimeMillis()

    val primaryText = ColorProvider(Color(0xFFF5F7FB))
    val labelText = ColorProvider(Color(0xFFD6DEEC))
    val noteNormal = ColorProvider(Color(0xFFA1AEC7))
    val noteStale = ColorProvider(Color(0xFFF6B777))
    val footerColor = ColorProvider(Color(0xFF8898B5))

    Column(
        modifier = GlanceModifier
            .fillMaxSize()
            .background(ImageProvider(R.drawable.widget_card_bg))
            .padding(horizontal = 10.dp, vertical = 11.dp),
        horizontalAlignment = Alignment.Horizontal.CenterHorizontally,
        verticalAlignment = Alignment.Vertical.CenterVertically,
    ) {
        Row(
            modifier = GlanceModifier.fillMaxWidth(),
            verticalAlignment = Alignment.Vertical.CenterVertically,
        ) {
            for (provider in ProviderId.entries) {
                val data = snapshot?.providers?.get(provider)
                val windows = data?.windows.orEmpty()
                val window = QuotaParser.selectWindow(windows, selectedPeriods[provider])
                val percent = window?.remaining
                val shouldAnimate = animTarget == "all" || animTarget == provider.key
                val displayPercent = if (shouldAnimate) {
                    QuotaParser.easedProgress(percent, animFactor)
                } else {
                    percent
                }
                val balance = if (provider == ProviderId.DEEPSEEK) data?.balance else null
                val masked = provider == ProviderId.DEEPSEEK && balance != null && deepSeekMasked
                val stale = QuotaParser.isStale(data, nowMs)

                val valueText = when {
                    balance != null -> if (masked) QuotaParser.maskBalance(balance) else balance
                    displayPercent != null -> QuotaParser.formatPercent(displayPercent)
                    else -> "—"
                }
                val titleText = if (window != null) {
                    "${provider.displayName} ${window.period.label}"
                } else {
                    provider.displayName
                }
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

                val clickAction = if (provider == ProviderId.DEEPSEEK) {
                    actionRunCallback<ToggleDeepSeekMaskAction>()
                } else {
                    actionRunCallback<CyclePeriodAction>(
                        actionParametersOf(CyclePeriodAction.PROVIDER_KEY to provider.key)
                    )
                }

                val ringBitmap = RingRenderer.render(context, provider, displayPercent)

                Column(
                    modifier = GlanceModifier
                        .defaultWeight()
                        .clickable(clickAction),
                    horizontalAlignment = Alignment.Horizontal.CenterHorizontally,
                ) {
                    Image(
                        provider = ImageProvider(ringBitmap),
                        contentDescription = titleText,
                        modifier = GlanceModifier.size(52.dp),
                        contentScale = ContentScale.Fit,
                    )
                    Spacer(modifier = GlanceModifier.height(3.dp))
                    Text(
                        text = valueText,
                        maxLines = 1,
                        style = TextStyle(
                            color = primaryText,
                            fontSize = 15.sp,
                            fontWeight = FontWeight.Bold,
                            textAlign = TextAlign.Center,
                        ),
                    )
                    Text(
                        text = titleText,
                        maxLines = 1,
                        style = TextStyle(
                            color = labelText,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Medium,
                            textAlign = TextAlign.Center,
                        ),
                    )
                    Text(
                        text = noteText,
                        maxLines = 1,
                        style = TextStyle(
                            color = if (stale) noteStale else noteNormal,
                            fontSize = 10.sp,
                            textAlign = TextAlign.Center,
                        ),
                    )
                }
            }
        }

        Spacer(modifier = GlanceModifier.height(7.dp))

        val footerText = when {
            !configured -> "点击配置 Cloudflare 网址与读取密码"
            snapshot != null -> {
                val prefix = if (offline) "缓存快照 · " else "云端同步 · "
                prefix + QuotaParser.formatAge(nowMs - snapshot.generatedAtMs)
            }
            else -> "点击刷新或检查云端配置"
        }

        val footerAction = if (configured) {
            actionRunCallback<RefreshQuotaAction>()
        } else {
            actionStartActivity<MainActivity>()
        }

        Box(
            modifier = GlanceModifier
                .fillMaxWidth()
                .clickable(footerAction),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = footerText,
                maxLines = 1,
                style = TextStyle(
                    color = footerColor,
                    fontSize = 10.sp,
                    textAlign = TextAlign.Center,
                ),
            )
        }
    }
}
