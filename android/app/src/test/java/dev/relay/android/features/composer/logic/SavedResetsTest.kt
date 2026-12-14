package dev.relay.android.features.composer.logic

import dev.relay.android.remote.model.RemoteJson
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.ZoneOffset

// Mirrors ios/RelayKit/Tests/RelayRemoteTests/SavedResetsTests.swift.
class SavedResetsTest {
    private val utc = ZoneOffset.UTC
    private val dec26 = 1_798_266_373_812L // 2026-12-26T06:26:13Z
    private val jan3 = 1_798_934_400_000L // 2027-01-03

    @Test fun `reads the resets a desktop sends and leaves them out for an older one`() {
        val usage = RemoteJson.decodeFromString<ProviderUsage>(
            """{"provider":"codex","windows":[],"resets":{"count":1,"usable":0,"credits":[{"id":"c1","expiresAt":$dec26}]}}""",
        )
        assertEquals(SavedResets(1, 0, listOf(SavedResetCredit("c1", dec26))), usage.resets)
        assertNull(RemoteJson.decodeFromString<ProviderUsage>("""{"provider":"codex","windows":[]}""").resets)
    }

    @Test fun `says how many and when the first runs out`() {
        assertEquals("1 reset available", savedResetsTitle(SavedResets(1)))
        assertEquals("2 resets available", savedResetsTitle(SavedResets(2)))
        assertNull(resetExpiryWords(SavedResets(2), utc))
        assertEquals("no expiry", resetExpiryWords(SavedResets(1, credits = listOf(SavedResetCredit("a"))), utc))
        assertEquals("runs out Dec 26", resetExpiryWords(SavedResets(1, credits = listOf(SavedResetCredit("a", dec26))), utc))
        val two = listOf(SavedResetCredit("a", dec26), SavedResetCredit("b", jan3))
        assertEquals("first runs out Dec 26", resetExpiryWords(SavedResets(2, credits = two), utc))
        val oneDated = listOf(SavedResetCredit("a"), SavedResetCredit("b", jan3))
        assertEquals("one runs out Jan 3", resetExpiryWords(SavedResets(2, credits = oneDated), utc))
    }

    @Test fun `only a zero from Codex blocks them`() {
        assertTrue(resetsBlocked(SavedResets(1, 0)))
        assertFalse(resetsBlocked(SavedResets(1, 1)))
        assertFalse(resetsBlocked(SavedResets(1, null)))
    }

    @Test fun `asks before spending and says which reset it uses`() {
        assertEquals(
            "Reset usage for Codex? This spends one saved reset. This is the last saved reset. Uses the reset that expires Dec 26.",
            resetConfirmWords(SavedResets(1, 1, listOf(SavedResetCredit("a", dec26))), utc),
        )
        assertEquals(
            "Reset usage for Codex? This spends one saved reset. 2 resets will remain.",
            resetConfirmWords(SavedResets(3), utc),
        )
    }

    @Test fun `says what Codex answered when it didn't spend one`() {
        assertNull(resetOutcomeWords("reset"))
        assertEquals("Codex says these limits don’t need a reset right now.", resetOutcomeWords("nothingToReset"))
        assertEquals(
            "Codex answered in a way Relay doesn’t know. Check again to see whether it went through.",
            resetOutcomeWords("somethingNew"),
        )
    }

    @Test fun `sends the same key again until Codex answers clearly`() {
        val attempts = ResetAttempts()
        val resets = SavedResets(2, 1, listOf(SavedResetCredit("first", dec26), SavedResetCredit("second", jan3)))
        val first = attempts.next("mac", resets)
        assertEquals("first", first.creditId)
        // A failed call never answers; an unknown outcome may have spent it.
        assertEquals(first, attempts.next("mac", resets))
        attempts.answered("mac", first, "unknown")
        assertTrue(attempts.waiting("mac"))
        assertEquals(first, attempts.next("mac", SavedResets(1, 1, listOf(SavedResetCredit("second", jan3)))))
        assertNotEquals(first, attempts.next("other", resets))
        attempts.answered("mac", first, "reset")
        assertFalse(attempts.waiting("mac"))
        val after = attempts.next("mac", SavedResets(1, 1, listOf(SavedResetCredit("second", jan3))))
        assertNotEquals(first.key, after.key)
        assertEquals("second", after.creditId)
    }
}
