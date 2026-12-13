package io.agentquota.widget.ui

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.agentquota.widget.data.ProviderId
import io.agentquota.widget.data.QuotaParser
import io.agentquota.widget.data.QuotaRepository
import io.agentquota.widget.data.QuotaSnapshot
import io.agentquota.widget.data.SecureStorage
import io.agentquota.widget.data.SyncResult
import io.agentquota.widget.widget.AgentQuotaWidgetReceiver
import io.agentquota.widget.widget.AgentQuotaWidgetUpdater
import io.agentquota.widget.worker.QuotaSyncWorker
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val appWidgetId = intent?.extras?.getInt(
            AppWidgetManager.EXTRA_APPWIDGET_ID,
            AppWidgetManager.INVALID_APPWIDGET_ID,
        ) ?: AppWidgetManager.INVALID_APPWIDGET_ID

        if (appWidgetId != AppWidgetManager.INVALID_APPWIDGET_ID) {
            setResult(RESULT_CANCELED)
        }

        setContent {
            MaterialTheme(
                colorScheme = darkColorScheme(
                    background = Color(0xFF0E131F),
                    surface = Color(0xFF151B29),
                    primary = Color(0xFF5BD7B1),
                    onPrimary = Color(0xFF0E131F),
                    onBackground = Color(0xFFF5F7FB),
                    onSurface = Color(0xFFF5F7FB),
                )
            ) {
                Surface(modifier = Modifier.fillMaxSize(), color = Color(0xFF0E131F)) {
                    SetupScreen(
                        onSaved = {
                            if (appWidgetId != AppWidgetManager.INVALID_APPWIDGET_ID) {
                                val resultIntent = Intent().putExtra(
                                    AppWidgetManager.EXTRA_APPWIDGET_ID,
                                    appWidgetId,
                                )
                                setResult(RESULT_OK, resultIntent)
                                finish()
                            }
                        },
                        onPinWidget = { requestPinWidget() },
                    )
                }
            }
        }
    }

    private fun requestPinWidget() {
        val manager = AppWidgetManager.getInstance(this)
        val provider = ComponentName(this, AgentQuotaWidgetReceiver::class.java)
        if (manager.isRequestPinAppWidgetSupported) {
            val accepted = manager.requestPinAppWidget(provider, null, null)
            val tip = if (accepted) {
                "如未弹出添加提示，请长按桌面空白处从「安卓小部件/窗口小工具」手动添加"
            } else {
                "请长按手机桌面空白处 → 小组件/窗口小工具 → 找到 Agent Quota 添加"
            }
            Toast.makeText(this, tip, Toast.LENGTH_LONG).show()
        } else {
            Toast.makeText(
                this,
                "请长按手机桌面空白处 → 小组件 → 找到 Agent Quota 添加",
                Toast.LENGTH_LONG,
            ).show()
        }
    }
}

@Composable
private fun SetupScreen(
    onSaved: () -> Unit,
    onPinWidget: () -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    var cloudUrl by remember { mutableStateOf(SecureStorage.getCloudUrl(context)) }
    var readToken by remember { mutableStateOf(SecureStorage.getReadToken(context)) }
    var showToken by remember { mutableStateOf(false) }
    var widgetAnimEnabled by remember { mutableStateOf(SecureStorage.isWidgetAnimationEnabled(context)) }
    var busy by remember { mutableStateOf(false) }
    var statusText by remember { mutableStateOf<String?>(null) }
    var statusError by remember { mutableStateOf(false) }
    var snapshot by remember { mutableStateOf(SecureStorage.getCachedSnapshot(context)) }
    var offline by remember { mutableStateOf(SecureStorage.isLastSyncOffline(context)) }

    var previewPeriods by remember { mutableStateOf<Map<ProviderId, String?>>(emptyMap()) }
    var previewDeepSeekMasked by remember { mutableStateOf(false) }
    var globalAnimSeed by remember { mutableIntStateOf(0) }
    var providerAnimSeeds by remember { mutableStateOf<Map<ProviderId, Int>>(emptyMap()) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 20.dp, vertical = 24.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Text(
            text = "Agent Quota",
            fontSize = 24.sp,
            fontWeight = FontWeight.Bold,
            color = Color(0xFFF5F7FB),
        )
        Text(
            text = "点击桌面小组件中的 Codex / Gemini / Grok 可切换周期并播放圆环展开动画，点 DeepSeek 可隐藏或显示余额，点底部时间栏可立刻刷新。",
            fontSize = 13.sp,
            color = Color(0xFFA1AEC7),
            lineHeight = 19.sp,
        )

        WidgetPreviewCard(
            snapshot = snapshot,
            offline = offline,
            selectedPeriods = previewPeriods,
            deepSeekMasked = previewDeepSeekMasked,
            globalAnimSeed = globalAnimSeed,
            providerAnimSeeds = providerAnimSeeds,
            onTapProvider = { provider ->
                if (provider == ProviderId.DEEPSEEK) {
                    previewDeepSeekMasked = !previewDeepSeekMasked
                } else {
                    val windows = snapshot?.providers?.get(provider)?.windows.orEmpty()
                    val next = QuotaParser.nextPeriodKey(windows, previewPeriods[provider])
                    if (next != null) {
                        previewPeriods = previewPeriods + (provider to next)
                    }
                    val nextSeed = (providerAnimSeeds[provider] ?: 0) + 1
                    providerAnimSeeds = providerAnimSeeds + (provider to nextSeed)
                }
            },
            onTapRefresh = {
                if (busy) return@WidgetPreviewCard
                scope.launch {
                    busy = true
                    val res = QuotaRepository.fetchAndCache(context)
                    when (res) {
                        is SyncResult.Success -> {
                            snapshot = res.snapshot
                            offline = false
                            globalAnimSeed += 1
                            statusText = "已从云端刷新最新额度"
                            statusError = false
                            AgentQuotaWidgetUpdater.updateAll(context)
                        }
                        is SyncResult.Failure -> {
                            snapshot = res.cached
                            offline = true
                            statusText = res.message
                            statusError = true
                        }
                    }
                    busy = false
                }
            },
        )

        val fieldColors = OutlinedTextFieldDefaults.colors(
            focusedBorderColor = Color(0xFF5BD7B1),
            unfocusedBorderColor = Color(0xFF343B4C),
            focusedLabelColor = Color(0xFF5BD7B1),
            unfocusedLabelColor = Color(0xFFA1AEC7),
            focusedTextColor = Color(0xFFF5F7FB),
            unfocusedTextColor = Color(0xFFF5F7FB),
        )

        OutlinedTextField(
            value = cloudUrl,
            onValueChange = { cloudUrl = it },
            label = { Text("Cloudflare 网址") },
            placeholder = { Text("https://agent-quota-relay.xxx.workers.dev", color = Color(0xFF606D85)) },
            singleLine = true,
            colors = fieldColors,
            modifier = Modifier.fillMaxWidth(),
        )

        OutlinedTextField(
            value = readToken,
            onValueChange = { readToken = it },
            label = { Text("读取密码（READ_TOKEN）") },
            placeholder = { Text("填入只读密钥", color = Color(0xFF606D85)) },
            singleLine = true,
            visualTransformation = if (showToken) VisualTransformation.None else PasswordVisualTransformation(),
            trailingIcon = {
                TextButton(onClick = { showToken = !showToken }) {
                    Text(if (showToken) "隐藏" else "显示", color = Color(0xFF7BA9FA), fontSize = 12.sp)
                }
            },
            colors = fieldColors,
            modifier = Modifier.fillMaxWidth(),
        )

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .background(Color(0xFF151B29))
                .padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Column(modifier = Modifier.weight(1f).padding(end = 12.dp)) {
                Text(
                    text = "桌面小组件圆环滑动动画",
                    color = Color(0xFFF5F7FB),
                    fontSize = 14.sp,
                    fontWeight = FontWeight.Medium,
                )
                Text(
                    text = "点击切换周期或刷新时从 0% 展开到当前进度",
                    color = Color(0xFF8898B5),
                    fontSize = 11.sp,
                )
            }
            Switch(
                checked = widgetAnimEnabled,
                onCheckedChange = { enabled ->
                    widgetAnimEnabled = enabled
                    SecureStorage.setWidgetAnimationEnabled(context, enabled)
                },
                colors = SwitchDefaults.colors(
                    checkedThumbColor = Color(0xFF0E131F),
                    checkedTrackColor = Color(0xFF5BD7B1),
                ),
            )
        }

        if (statusText != null) {
            Text(
                text = statusText!!,
                color = if (statusError) Color(0xFFF6B777) else Color(0xFF5BD7B1),
                fontSize = 13.sp,
            )
        }

        Button(
            onClick = {
                val normalized = QuotaParser.normalizeEndpoint(cloudUrl)
                if (normalized == null) {
                    statusText = "Cloudflare 网址必须以 https:// 开头"
                    statusError = true
                    return@Button
                }
                if (readToken.isBlank()) {
                    statusText = "请填写读取密码（READ_TOKEN）"
                    statusError = true
                    return@Button
                }
                scope.launch {
                    busy = true
                    SecureStorage.saveCredentials(context, cloudUrl, readToken)
                    QuotaSyncWorker.schedulePeriodic(context)
                    when (val result = QuotaRepository.fetchAndCache(context)) {
                        is SyncResult.Success -> {
                            snapshot = result.snapshot
                            offline = false
                            globalAnimSeed += 1
                            statusText = "保存并同步成功！现在可以把小组件添加到桌面了"
                            statusError = false
                            AgentQuotaWidgetUpdater.updateAll(context)
                            onSaved()
                        }
                        is SyncResult.Failure -> {
                            snapshot = result.cached
                            offline = true
                            statusText = "已保存配置，但同步失败：${result.message}"
                            statusError = true
                            AgentQuotaWidgetUpdater.updateAll(context)
                        }
                    }
                    busy = false
                }
            },
            enabled = !busy,
            colors = ButtonDefaults.buttonColors(
                containerColor = Color(0xFF5BD7B1),
                contentColor = Color(0xFF0E131F),
            ),
            modifier = Modifier
                .fillMaxWidth()
                .height(48.dp),
            shape = RoundedCornerShape(12.dp),
        ) {
            Text(if (busy) "正在同步..." else "保存并立即同步", fontWeight = FontWeight.SemiBold)
        }

        OutlinedButton(
            onClick = onPinWidget,
            modifier = Modifier
                .fillMaxWidth()
                .height(46.dp),
            shape = RoundedCornerShape(12.dp),
        ) {
            Text("添加小组件到桌面", color = Color(0xFFD6DEEC))
        }

        Text(
            text = "安全说明：网址与只读密码使用 Android Keystore 硬件级 AES-256-GCM 加密保存在本机，且已禁用系统云备份。本 App 不含任何账号凭据或第三方统计。",
            fontSize = 12.sp,
            color = Color(0xFF8898B5),
            lineHeight = 18.sp,
        )
    }
}

@Composable
private fun AnimatedQuotaRing(
    provider: ProviderId,
    percent: Float?,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val logoBitmap = remember(provider) {
        RingRenderer.getLogoBitmap(context, provider)?.asImageBitmap()
    }
    val accentColor = remember(provider) { Color(provider.accentColorInt) }

    Box(
        modifier = modifier.size(52.dp),
        contentAlignment = Alignment.Center,
    ) {
        Canvas(modifier = Modifier.fillMaxSize()) {
            val strokePx = 4.dp.toPx()
            val inset = 5.dp.toPx()
            val diameter = size.minDimension - inset * 2f
            val topLeft = Offset(inset, inset)
            val arcSize = Size(diameter, diameter)

            drawArc(
                color = Color(0xFF343B4C),
                startAngle = 0f,
                sweepAngle = 360f,
                useCenter = false,
                topLeft = topLeft,
                size = arcSize,
                style = Stroke(width = strokePx),
            )

            if (percent != null && percent.isFinite() && percent > 0f) {
                val sweep = (360f * (percent / 100f)).coerceIn(2f, 360f)
                drawArc(
                    color = accentColor,
                    startAngle = -90f,
                    sweepAngle = sweep,
                    useCenter = false,
                    topLeft = topLeft,
                    size = arcSize,
                    style = Stroke(width = strokePx, cap = StrokeCap.Round),
                )
            }
        }
        if (logoBitmap != null) {
            Image(
                bitmap = logoBitmap,
                contentDescription = provider.displayName,
                modifier = Modifier.size(20.dp),
            )
        }
    }
}

@Composable
private fun WidgetPreviewCard(
    snapshot: QuotaSnapshot?,
    offline: Boolean,
    selectedPeriods: Map<ProviderId, String?>,
    deepSeekMasked: Boolean,
    globalAnimSeed: Int,
    providerAnimSeeds: Map<ProviderId, Int>,
    onTapProvider: (ProviderId) -> Unit,
    onTapRefresh: () -> Unit,
) {
    val nowMs = System.currentTimeMillis()

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(22.dp))
            .background(Color(0xFF151B29))
            .padding(horizontal = 10.dp, vertical = 14.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            for (provider in ProviderId.entries) {
                val data = snapshot?.providers?.get(provider)
                val windows = data?.windows.orEmpty()
                val window = QuotaParser.selectWindow(windows, selectedPeriods[provider])
                val percent = window?.remaining
                val balance = if (provider == ProviderId.DEEPSEEK) data?.balance else null
                val masked = provider == ProviderId.DEEPSEEK && balance != null && deepSeekMasked
                val stale = QuotaParser.isStale(data, nowMs)

                val animSeed = globalAnimSeed + (providerAnimSeeds[provider] ?: 0)
                val animatedPercent = remember(provider) { Animatable(0f) }
                LaunchedEffect(percent, window?.period, animSeed) {
                    if (percent != null && percent.isFinite()) {
                        animatedPercent.snapTo(0f)
                        animatedPercent.animateTo(
                            targetValue = percent.toFloat().coerceIn(0f, 100f),
                            animationSpec = tween(durationMillis = 750, easing = FastOutSlowInEasing),
                        )
                    } else {
                        animatedPercent.snapTo(0f)
                    }
                }

                val shownPercent = if (percent != null) animatedPercent.value.toDouble() else null
                val valueText = when {
                    balance != null -> if (masked) QuotaParser.maskBalance(balance) else balance
                    shownPercent != null -> QuotaParser.formatPercent(shownPercent)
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

                Column(
                    modifier = Modifier
                        .weight(1f)
                        .clip(RoundedCornerShape(10.dp))
                        .clickable { onTapProvider(provider) }
                        .padding(vertical = 2.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    AnimatedQuotaRing(
                        provider = provider,
                        percent = if (percent != null) animatedPercent.value else null,
                    )
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(
                        text = valueText,
                        color = Color(0xFFF5F7FB),
                        fontSize = 15.sp,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        textAlign = TextAlign.Center,
                    )
                    Text(
                        text = titleText,
                        color = Color(0xFFD6DEEC),
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        textAlign = TextAlign.Center,
                    )
                    Text(
                        text = noteText,
                        color = if (stale) Color(0xFFF6B777) else Color(0xFFA1AEC7),
                        fontSize = 10.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        textAlign = TextAlign.Center,
                    )
                }
            }
        }

        Spacer(modifier = Modifier.height(8.dp))

        val footerText = if (snapshot != null) {
            (if (offline) "缓存快照 · " else "云端同步 · ") + QuotaParser.formatAge(nowMs - snapshot.generatedAtMs)
        } else {
            "预览（保存配置后自动拉取云端数据）"
        }

        Text(
            text = footerText,
            color = Color(0xFF8898B5),
            fontSize = 10.sp,
            modifier = Modifier
                .clip(RoundedCornerShape(6.dp))
                .clickable { onTapRefresh() }
                .padding(horizontal = 8.dp, vertical = 2.dp),
        )
    }
}
