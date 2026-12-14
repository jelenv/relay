package dev.relay.android.features.composer

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import dev.relay.android.features.composer.logic.RESETS_BLOCKED_WORDS
import dev.relay.android.features.composer.logic.RESET_RETRY_WORDS
import dev.relay.android.features.composer.logic.SavedResets
import dev.relay.android.features.composer.logic.resetConfirmWords
import dev.relay.android.features.composer.logic.resetExpiryWords
import dev.relay.android.features.composer.logic.resetOutcomeWords
import dev.relay.android.features.composer.logic.resetsBlocked
import dev.relay.android.features.composer.logic.savedResetsTitle
import dev.relay.android.ui.Button
import dev.relay.android.ui.ButtonVariant
import dev.relay.android.ui.ConfirmDialog
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.launch

// The desktop's saved resets in the usage popover (src/features/agents/saved-resets).

/**
 * Spending a saved reset on the computer: `redeem` answers Codex's outcome and has already
 * shown the limits read after it; `waiting` says an earlier tap is still unanswered.
 */
class ResetAction(val waiting: () -> Boolean, val redeem: suspend (SavedResets) -> String)

/** How many saved resets the Codex account has, when the first lapses, and a way to spend one. */
@Composable
internal fun SavedResetsTile(resets: SavedResets, action: ResetAction?) {
    val scope = rememberCoroutineScope()
    var asking by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var note by remember { mutableStateOf<String?>(null) }

    fun spend(action: ResetAction) {
        busy = true
        note = null
        scope.launch {
            try {
                note = resetOutcomeWords(action.redeem(resets))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                note = listOfNotNull(e.message, RESET_RETRY_WORDS).joinToString(" ")
            } finally {
                busy = false
            }
        }
    }

    UsageTile(savedResetsTitle(resets), resetExpiryWords(resets).orEmpty()) {
        if (resetsBlocked(resets)) Hint(RESETS_BLOCKED_WORDS)
        note?.let { Hint(it) }
        if (action != null) {
            // An unanswered tap may be sent again, whatever Codex says now.
            val usable = !resetsBlocked(resets) || action.waiting()
            Button(
                if (busy) "Resetting…" else "Reset usage…",
                { asking = true },
                enabled = usable && !busy,
                variant = ButtonVariant.Secondary,
            )
        }
    }
    if (asking && action != null) {
        ConfirmDialog(
            "Use one saved reset?",
            onConfirm = { spend(action) },
            onDismiss = { asking = false },
            message = resetConfirmWords(resets),
            confirmText = "Use 1 reset",
        )
    }
}
