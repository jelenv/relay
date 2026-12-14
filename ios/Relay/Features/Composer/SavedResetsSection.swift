import RelayRemote
import SwiftUI

// The desktop's saved resets in the usage popover (src/features/agents/saved-resets); Android's
// SavedResetsViews.kt.

/// How many saved resets the Codex account has and when the first lapses.
struct SavedResetsSection: View {
    let resets: SavedResets
    @Environment(\.colors) private var colors

    var body: some View {
        Section {
            LabeledContent(savedResetsTitle(resets), value: resetExpiryWords(resets) ?? "")
        } header: {
            Text("Saved resets")
        } footer: {
            if resetsBlocked(resets) { Text(resetsBlockedWords) }
        }
        .cardRow()
    }
}
