package dev.relay.android.features.composer.logic

import kotlinx.serialization.Serializable
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

// shared/provider-usage.ts SavedResets and the desktop's saved-resets.ts.

@Serializable
data class SavedResetCredit(val id: String, val expiresAt: Long? = null)

/** A Codex account's saved resets: how many, how many Codex would apply now (null when it didn't say), first to lapse first. */
@Serializable
data class SavedResets(val count: Int, val usable: Int? = null, val credits: List<SavedResetCredit> = emptyList())

private val day = DateTimeFormatter.ofPattern("MMM d", Locale.US)

private fun dayLabel(at: Long, zone: ZoneId) = day.format(Instant.ofEpochMilli(at).atZone(zone))

fun savedResetsTitle(resets: SavedResets) = "${resets.count} ${if (resets.count == 1) "reset" else "resets"} available"

/** "runs out Dec 26", "first runs out Dec 26", "no expiry"; null when Codex only gave a count. */
fun resetExpiryWords(resets: SavedResets, zone: ZoneId = ZoneId.systemDefault()): String? {
    if (resets.credits.isEmpty()) return null
    val dated = resets.credits.mapNotNull { it.expiresAt }
    if (dated.isEmpty()) return "no expiry"
    val first = dayLabel(dated.min(), zone)
    if (resets.count == 1) return "runs out $first"
    return "${if (dated.size == 1) "one" else "first"} runs out $first"
}

/** Codex said none of them would apply right now. */
fun resetsBlocked(resets: SavedResets) = resets.usable == 0

const val RESETS_BLOCKED_WORDS = "Codex says this reset can’t be used yet"

/** What `redeemCodexReset` answers: Codex's outcome and the limits read after it. */
@Serializable
data class CodexResetResult(val outcome: String, val usage: ProviderUsage)

/** One tap's request: Codex's idempotency key and the reset it asked for. */
data class ResetAttempt(val key: String, val creditId: String?)

/**
 * The attempt to send again on the next tap: none once Codex gave a clear
 * answer, the same one when it didn't, because an answer Relay doesn't know
 * may have spent the reset and only the same key can't spend a second.
 */
fun attemptAfter(attempt: ResetAttempt, outcome: String): ResetAttempt? = when (outcome) {
    "reset", "nothingToReset", "noCredit", "alreadyRedeemed" -> null
    else -> attempt
}

/** What to say when Codex didn't spend the reset; null when it did. */
fun resetOutcomeWords(outcome: String): String? = when (outcome) {
    "reset" -> null
    "nothingToReset" -> "Codex says these limits don’t need a reset right now."
    "noCredit" -> "There are no saved resets left on this account."
    "alreadyRedeemed" -> "That reset was already used. Check again to see what’s left."
    else -> "Codex answered in a way Relay doesn’t know. Check again to see whether it went through."
}

const val RESET_RETRY_WORDS = "Trying again can’t spend a second reset."

/** The confirm's message: what one tap spends and which reset it uses. */
fun resetConfirmWords(resets: SavedResets, zone: ZoneId = ZoneId.systemDefault()): String {
    val remaining = resets.count - 1
    val left = if (remaining > 0) {
        "$remaining ${if (remaining == 1) "reset will" else "resets will"} remain."
    } else {
        "This is the last saved reset."
    }
    val uses = resets.credits.firstOrNull()?.expiresAt?.let { " Uses the reset that expires ${dayLabel(it, zone)}." }.orEmpty()
    return "Reset usage for Codex? This spends one saved reset. $left$uses"
}

/**
 * The attempt each computer's next tap sends, kept past the sheet closing:
 * after an unclear answer, or none, the next tap must send the same key.
 */
class ResetAttempts {
    private val pending = ConcurrentHashMap<String, ResetAttempt>()

    fun waiting(computer: String) = pending.containsKey(computer)

    /** The first to lapse, as Codex listed them, unless an earlier tap's is still unanswered. */
    fun next(computer: String, resets: SavedResets): ResetAttempt =
        pending.getOrPut(computer) { ResetAttempt(UUID.randomUUID().toString(), resets.credits.firstOrNull()?.id) }

    fun answered(computer: String, attempt: ResetAttempt, outcome: String) {
        if (attemptAfter(attempt, outcome) == null) pending.remove(computer, attempt)
    }
}
