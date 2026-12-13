package io.agentquota.widget.ui

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import io.agentquota.widget.R
import io.agentquota.widget.data.ProviderId
import java.util.concurrent.ConcurrentHashMap

/**
 * Renders the circular quota ring with centered white monochrome brand logo,
 * visually matching the iPhone Scriptable widget.
 *
 * Brand logo PNGs are sourced from @lobehub/icons-static-png@1.97.0 (MIT License, LobeHub).
 */
object RingRenderer {
    private const val TRACK_COLOR = 0xFF343B4C.toInt()
    private const val BITMAP_SIZE_PX = 112 // ~2.15x crisp density at 52dp, fast for partial widget updates
    private val logoCache = ConcurrentHashMap<ProviderId, Bitmap>()

    fun getLogoBitmap(context: Context, provider: ProviderId): Bitmap? {
        logoCache[provider]?.let { if (!it.isRecycled) return it }
        val logoRes = when (provider) {
            ProviderId.CODEX -> R.drawable.logo_codex
            ProviderId.GEMINI -> R.drawable.logo_gemini
            ProviderId.DEEPSEEK -> R.drawable.logo_deepseek
            ProviderId.GROK -> R.drawable.logo_grok
        }
        val decoded = BitmapFactory.decodeResource(context.applicationContext.resources, logoRes)
        if (decoded != null) {
            logoCache[provider] = decoded
        }
        return decoded
    }

    fun render(context: Context, provider: ProviderId, percent: Double?): Bitmap {
        val size = BITMAP_SIZE_PX
        val scale = size / 52f
        val center = size / 2f
        val radius = 21f * scale
        val strokeWidth = 4f * scale

        val bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val bounds = RectF(center - radius, center - radius, center + radius, center + radius)

        val trackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            color = TRACK_COLOR
            this.strokeWidth = strokeWidth
        }
        canvas.drawOval(bounds, trackPaint)

        if (percent != null && percent.isFinite() && percent > 0.0) {
            val arcPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.STROKE
                color = provider.accentColorInt
                this.strokeWidth = strokeWidth
                strokeCap = Paint.Cap.ROUND
            }
            if (percent >= 100.0) {
                canvas.drawOval(bounds, arcPaint)
            } else {
                val sweep = (360.0 * (percent / 100.0)).toFloat().coerceIn(2f, 359.5f)
                canvas.drawArc(bounds, -90f, sweep, false, arcPaint)
            }
        }

        val logo = getLogoBitmap(context, provider)
        if (logo != null && !logo.isRecycled) {
            val halfLogo = 10f * scale
            val dst = RectF(center - halfLogo, center - halfLogo, center + halfLogo, center + halfLogo)
            val logoPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
            canvas.drawBitmap(logo, null, dst, logoPaint)
        }

        return bitmap
    }
}
