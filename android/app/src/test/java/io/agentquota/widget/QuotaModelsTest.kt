package io.agentquota.widget

import io.agentquota.widget.data.Period
import io.agentquota.widget.data.ProviderId
import io.agentquota.widget.data.QuotaParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class QuotaModelsTest {
    private val sampleJson = """
        {
          "version": 1,
          "generatedAt": "2026-12-13T09:20:00.000Z",
          "providers": {
            "codex": {
              "status": "ok",
              "readAt": "2026-12-13T09:18:00.000Z",
              "windows": [
                { "period": "weekly", "remaining": 88 },
                { "period": "five_hour", "remaining": 52, "resetsAt": "2026-12-13T09:44:00.000Z" }
              ]
            },
            "gemini": {
              "status": "ok",
              "readAt": "2026-12-13T09:19:00.000Z",
              "windows": [
                { "period": "five_hour", "remaining": 98, "resetsAt": "2026-12-13T09:23:00.000Z" }
              ]
            },
            "deepseek": {
              "status": "ok",
              "readAt": "2026-12-13T06:20:00.000Z",
              "balance": "¥12.15"
            },
            "grok": {
              "status": "ok",
              "readAt": "2026-12-13T09:18:00.000Z",
              "windows": [
                { "period": "weekly", "remaining": 100, "resetsAt": "2026-12-14T10:00:00.000Z" }
              ]
            }
          }
        }
    """.trimIndent()

    @Test
    fun parsesSnapshotOrdersWindowsAndCyclesPeriods() {
        val snapshot = QuotaParser.parse(sampleJson)
        assertNotNull(snapshot)
        val codex = snapshot!!.providers[ProviderId.CODEX]!!
        assertEquals(listOf(Period.FIVE_HOUR, Period.WEEKLY), codex.windows.map { it.period })
        assertEquals("weekly", QuotaParser.nextPeriodKey(codex.windows, null))
        assertEquals("five_hour", QuotaParser.nextPeriodKey(codex.windows, "weekly"))
        assertEquals("¥12.15", snapshot.providers[ProviderId.DEEPSEEK]!!.balance)
    }

    @Test
    fun masksBalancesPreservingCurrency() {
        assertEquals("¥••••", QuotaParser.maskBalance("¥12.15"))
        assertEquals("\$••••", QuotaParser.maskBalance("\$4.50"))
        assertEquals("•••• CNY", QuotaParser.maskBalance("12.15 CNY"))
        assertEquals("••••", QuotaParser.maskBalance("12.15"))
    }

    @Test
    fun normalizesCloudEndpointsSecurely() {
        assertEquals(
            "https://quota.example.workers.dev/quota",
            QuotaParser.normalizeEndpoint("https://quota.example.workers.dev")
        )
        assertEquals(
            "https://quota.example.workers.dev/quota",
            QuotaParser.normalizeEndpoint("https://quota.example.workers.dev/quota/")
        )
        assertNull(QuotaParser.normalizeEndpoint("http://quota.example.workers.dev"))
    }

    @Test
    fun formatsPercentagesCountdownsAndAges() {
        assertEquals("<1%", QuotaParser.formatPercent(0.4))
        assertEquals("52%", QuotaParser.formatPercent(52.3))
        assertEquals("待更新", QuotaParser.formatReset(1000L, 2000L))
        assertEquals("24分后", QuotaParser.formatReset(24 * 60_000L, 0L))
        assertEquals("1天后", QuotaParser.formatReset(25 * 60 * 60_000L, 0L))
        assertEquals("刚刚", QuotaParser.formatAge(30_000L))
        assertEquals("2分前", QuotaParser.formatAge(125_000L))
        assertEquals("3时前", QuotaParser.formatAge(3 * 3600_000L))
    }

    @Test
    fun easesRingSweepFromZeroToTarget() {
        assertEquals(0.0f, QuotaParser.WIDGET_SWEEP_FRAMES.first(), 0.0001f)
        assertEquals(1.0f, QuotaParser.WIDGET_SWEEP_FRAMES.last(), 0.0001f)
        assertEquals(0.0, QuotaParser.easedProgress(70.0, 0.0f)!!, 0.001)
        assertEquals(35.0, QuotaParser.easedProgress(70.0, 0.5f)!!, 0.001)
        assertEquals(70.0, QuotaParser.easedProgress(70.0, 1.0f)!!, 0.001)
        assertNull(QuotaParser.easedProgress(null, 0.5f))
    }
}
