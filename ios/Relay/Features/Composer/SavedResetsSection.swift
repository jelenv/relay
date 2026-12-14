import RelayRemote
import SwiftUI

// The desktop's saved resets in the usage popover (src/features/agents/saved-resets); Android's
// SavedResetsViews.kt.

/// How many saved resets the Codex account has, when the first lapses, and a way to spend one.
struct SavedResetsSection: View {
    let resets: SavedResets
    @Environment(Connection.self) private var connection
    @Environment(\.colors) private var colors
    @State private var asking = false
    @State private var busy = false
    @State private var note: String?

    var body: some View {
        Section {
            LabeledContent(savedResetsTitle(resets), value: resetExpiryWords(resets) ?? "")
            if connection.spendsResets {
                Button(busy ? "Resetting…" : "Reset usage…") { asking = true }
                    .foregroundStyle(colors.accent)
                    .disabled(!usable || busy)
            }
        } header: {
            Text("Saved resets")
        } footer: {
            let lines = [resetsBlocked(resets) ? resetsBlockedWords : nil, note].compactMap { $0 }
            if !lines.isEmpty { Text(lines.joined(separator: "\n")) }
        }
        .cardRow()
        .alert("Use one saved reset?", isPresented: $asking) {
            Button("Cancel", role: .cancel) {}
            Button("Use 1 reset") { spend() }
        } message: {
            Text(resetConfirmWords(resets))
        }
    }

    /// An unanswered tap may be sent again, whatever Codex says now.
    private var usable: Bool {
        !resetsBlocked(resets) || connection.active.map { connection.resetAttempts.waiting($0) } == true
    }

    private func spend() {
        busy = true
        note = nil
        Task {
            do {
                note = resetOutcomeWords(try await connection.redeemCodexReset(resets))
            } catch is CancellationError {
            } catch {
                note = "\(error.localizedDescription) \(resetRetryWords)"
            }
            busy = false
        }
    }
}
