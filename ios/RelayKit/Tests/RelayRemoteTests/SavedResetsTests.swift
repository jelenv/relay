import Foundation
import Testing

@testable import RelayRemote

// Mirrors android/app/src/test/.../composer/logic/SavedResetsTest.kt.
struct SavedResetsTests {
    let utc = TimeZone(identifier: "UTC")!
    let dec26: Int64 = 1_798_266_373_812  // 2026-12-26T06:26:13Z
    let jan3: Int64 = 1_798_934_400_000  // 2027-01-03

    @Test func readsTheResetsADesktopSendsAndLeavesThemOutForAnOlderOne() throws {
        let json = #"{"provider":"codex","windows":[],"resets":{"count":1,"usable":0,"credits":[{"id":"c1","expiresAt":\#(dec26)}]}}"#
        let usage = try JSONDecoder().decode(ProviderUsage.self, from: Data(json.utf8))
        #expect(usage.resets == SavedResets(count: 1, usable: 0, credits: [SavedResetCredit(id: "c1", expiresAt: dec26)]))
        let older = try JSONDecoder().decode(ProviderUsage.self, from: Data(#"{"provider":"codex","windows":[]}"#.utf8))
        #expect(older.resets == nil)
    }

    @Test func saysHowManyAndWhenTheFirstRunsOut() {
        #expect(savedResetsTitle(SavedResets(count: 1)) == "1 reset available")
        #expect(savedResetsTitle(SavedResets(count: 2)) == "2 resets available")
        #expect(resetExpiryWords(SavedResets(count: 2), timeZone: utc) == nil)
        #expect(resetExpiryWords(SavedResets(count: 1, credits: [.init(id: "a")]), timeZone: utc) == "no expiry")
        #expect(
            resetExpiryWords(SavedResets(count: 1, credits: [.init(id: "a", expiresAt: dec26)]), timeZone: utc)
                == "runs out Dec 26")
        let two = [SavedResetCredit(id: "a", expiresAt: dec26), SavedResetCredit(id: "b", expiresAt: jan3)]
        #expect(resetExpiryWords(SavedResets(count: 2, credits: two), timeZone: utc) == "first runs out Dec 26")
        let oneDated = [SavedResetCredit(id: "a"), SavedResetCredit(id: "b", expiresAt: jan3)]
        #expect(resetExpiryWords(SavedResets(count: 2, credits: oneDated), timeZone: utc) == "one runs out Jan 3")
    }

    @Test func onlyAZeroFromCodexBlocksThem() {
        #expect(resetsBlocked(SavedResets(count: 1, usable: 0)))
        #expect(!resetsBlocked(SavedResets(count: 1, usable: 1)))
        #expect(!resetsBlocked(SavedResets(count: 1)))
    }
}
