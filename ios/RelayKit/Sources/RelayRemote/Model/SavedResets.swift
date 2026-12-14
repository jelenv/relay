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

public func savedResetsTitle(_ resets: SavedResets) -> String {
    "\(resets.count) \(resets.count == 1 ? "reset" : "resets") available"
}

/// "runs out Dec 26", "first runs out Dec 26", "no expiry"; nil when Codex only gave a count.
public func resetExpiryWords(_ resets: SavedResets, timeZone: TimeZone = .current) -> String? {
    guard !resets.credits.isEmpty else { return nil }
    guard let earliest = resets.credits.compactMap(\.expiresAt).min() else { return "no expiry" }
    let dated = resets.credits.filter { $0.expiresAt != nil }.count
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.timeZone = timeZone
    f.dateFormat = "MMM d"
    let first = f.string(from: Date(timeIntervalSince1970: Double(earliest) / 1000))
    if resets.count == 1 { return "runs out \(first)" }
    return "\(dated == 1 ? "one" : "first") runs out \(first)"
}

/// Codex said none of them would apply right now.
public func resetsBlocked(_ resets: SavedResets) -> Bool { resets.usable == 0 }

public let resetsBlockedWords = "Codex says this reset can’t be used yet"
