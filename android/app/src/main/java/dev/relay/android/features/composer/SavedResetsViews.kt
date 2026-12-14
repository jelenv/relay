package dev.relay.android.features.composer

import androidx.compose.runtime.Composable
import dev.relay.android.features.composer.logic.RESETS_BLOCKED_WORDS
import dev.relay.android.features.composer.logic.SavedResets
import dev.relay.android.features.composer.logic.resetExpiryWords
import dev.relay.android.features.composer.logic.resetsBlocked
import dev.relay.android.features.composer.logic.savedResetsTitle

// The desktop's saved resets in the usage popover (src/features/agents/saved-resets).

/** How many saved resets the Codex account has and when the first lapses. */
@Composable
internal fun SavedResetsTile(resets: SavedResets) {
    UsageTile(savedResetsTitle(resets), resetExpiryWords(resets).orEmpty()) {
        if (resetsBlocked(resets)) Hint(RESETS_BLOCKED_WORDS)
    }
}
