package dev.relay.android.features.composer.logic

import kotlinx.serialization.Serializable
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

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
