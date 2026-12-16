package dev.relay.android.features.composer.logic

import dev.relay.android.remote.model.AgentQuestion
import dev.relay.android.remote.model.RemoteJson
import dev.relay.android.remote.model.SubagentRun
import dev.relay.android.features.thread.subagentNow
import org.junit.Assert.assertEquals
import org.junit.Test

class AntigravityTest {
    @Test fun `native choice ids survive decoding`() {
        val question = RemoteJson.decodeFromString<AgentQuestion>("""{"id":"interaction_env","question":"Which environment?","allowCustomAnswer":false,"options":[{"label":"Same","value":"dev"},{"label":"Same","value":"prod"}]}""")
        assertEquals(false, question.allowCustomAnswer)
        assertEquals(listOf("dev", "prod"), question.options?.map { it.value })
    }

    @Test fun `batches do not pretend their children succeeded or can be stopped`() {
        val batch = RemoteJson.decodeFromString<SubagentRun>("""{"id":"batch","description":"Antigravity subagent batch","status":"idle","canStop":false,"started":0}""")
        assertEquals(false, batch.canStop)
        assertEquals("Child status unavailable", subagentNow(batch))
    }

    @Test fun `rings follow the pool the picked model draws on`() {
        fun window(id: String) = UsageWindow(kind = "session", usedPercent = 0.0, periodMs = 1, id = id)
        val windows = listOf(window("gemini-5h"), window("3p-5h"))
        assertEquals(listOf("gemini-5h"), planWindowsFor("antigravity", windows, "gemini-4-neon Gemini 4 Neon").map { it.id })
        assertEquals(listOf("3p-5h"), planWindowsFor("antigravity", windows, "claude-opus-5-5 Claude Opus 5.5").map { it.id })
        assertEquals(listOf("gemini-5h", "3p-5h"), planWindowsFor("antigravity", windows, null).map { it.id })
    }
}
