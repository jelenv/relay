import Foundation

// shared/provider-usage.ts SavedResets and the desktop's saved-resets.ts; Android's SavedResets.kt.

public struct SavedResetCredit: Codable, Sendable, Equatable {
    public var id: String
    public var expiresAt: Int64?

    public init(id: String, expiresAt: Int64? = nil) {
        self.id = id
        self.expiresAt = expiresAt
    }
}

/// A Codex account's saved resets: how many, how many Codex would apply now (nil when it didn't
/// say), first to lapse first.
public struct SavedResets: Codable, Sendable, Equatable {
    public var count: Int
    public var usable: Int?
    public var credits: [SavedResetCredit]

    public init(count: Int, usable: Int? = nil, credits: [SavedResetCredit] = []) {
        self.count = count
        self.usable = usable
        self.credits = credits
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        count = try c.decode(Int.self, forKey: .count)
        usable = try c.decodeIfPresent(Int.self, forKey: .usable)
        credits = try c.decodeIfPresent([SavedResetCredit].self, forKey: .credits) ?? []
    }
}

private func dayLabel(_ ms: Int64, _ timeZone: TimeZone) -> String {
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.timeZone = timeZone
    f.dateFormat = "MMM d"
    return f.string(from: Date(timeIntervalSince1970: Double(ms) / 1000))
}

public func savedResetsTitle(_ resets: SavedResets) -> String {
    "\(resets.count) \(resets.count == 1 ? "reset" : "resets") available"
}

/// "runs out Dec 26", "first runs out Dec 26", "no expiry"; nil when Codex only gave a count.
public func resetExpiryWords(_ resets: SavedResets, timeZone: TimeZone = .current) -> String? {
    guard !resets.credits.isEmpty else { return nil }
    guard let earliest = resets.credits.compactMap(\.expiresAt).min() else { return "no expiry" }
    let dated = resets.credits.filter { $0.expiresAt != nil }.count
    let first = dayLabel(earliest, timeZone)
    if resets.count == 1 { return "runs out \(first)" }
    return "\(dated == 1 ? "one" : "first") runs out \(first)"
}

/// Codex said none of them would apply right now.
public func resetsBlocked(_ resets: SavedResets) -> Bool { resets.usable == 0 }

public let resetsBlockedWords = "Codex says this reset can’t be used yet"

/// What `redeemCodexReset` answers: Codex's outcome and the limits read after it.
public struct CodexResetResult: Decodable, Sendable, Equatable {
    public var outcome: String
    public var usage: ProviderUsage
}

/// One tap's request: Codex's idempotency key and the reset it asked for.
public struct ResetAttempt: Sendable, Equatable {
    public var key: String
    public var creditId: String?

    public init(key: String, creditId: String?) {
        self.key = key
        self.creditId = creditId
    }
}

/// The attempt to send again on the next tap: none once Codex gave a clear answer, the same one
/// when it didn't, because an answer Relay doesn't know may have spent the reset and only the
/// same key can't spend a second.
public func attemptAfter(_ attempt: ResetAttempt, outcome: String) -> ResetAttempt? {
    switch outcome {
    case "reset", "nothingToReset", "noCredit", "alreadyRedeemed": nil
    default: attempt
    }
}

/// What to say when Codex didn't spend the reset; nil when it did.
public func resetOutcomeWords(_ outcome: String) -> String? {
    switch outcome {
    case "reset": nil
    case "nothingToReset": "Codex says these limits don’t need a reset right now."
    case "noCredit": "There are no saved resets left on this account."
    case "alreadyRedeemed": "That reset was already used. Check again to see what’s left."
    default: "Codex answered in a way Relay doesn’t know. Check again to see whether it went through."
    }
}

public let resetRetryWords = "Trying again can’t spend a second reset."

/// The confirm's message: what one tap spends and which reset it uses.
public func resetConfirmWords(_ resets: SavedResets, timeZone: TimeZone = .current) -> String {
    let remaining = resets.count - 1
    let left =
        remaining > 0
        ? "\(remaining) \(remaining == 1 ? "reset will" : "resets will") remain."
        : "This is the last saved reset."
    let uses = resets.credits.first?.expiresAt.map { " Uses the reset that expires \(dayLabel($0, timeZone))." } ?? ""
    return "Reset usage for Codex? This spends one saved reset. \(left)\(uses)"
}

/// The attempt each computer's next tap sends, kept past the sheet closing: after an unclear
/// answer, or none, the next tap must send the same key.
public struct ResetAttempts: Sendable {
    private var pending: [String: ResetAttempt] = [:]

    public init() {}

    public func waiting(_ computer: String) -> Bool { pending[computer] != nil }

    /// The first to lapse, as Codex listed them, unless an earlier tap's is still unanswered.
    public mutating func next(_ computer: String, _ resets: SavedResets) -> ResetAttempt {
        if let earlier = pending[computer] { return earlier }
        let attempt = ResetAttempt(key: UUID().uuidString.lowercased(), creditId: resets.credits.first?.id)
        pending[computer] = attempt
        return attempt
    }

    public mutating func answered(_ computer: String, _ attempt: ResetAttempt, outcome: String) {
        if attemptAfter(attempt, outcome: outcome) == nil, pending[computer] == attempt { pending[computer] = nil }
    }
}
