import RelayRemote

/// Below this the computer may sleep on battery (electron/app/keep-awake.ts batteryFloor).
private let lowBattery = 20.0

/// Plugged in says nothing; the battery shows only while it runs the computer, and only while connected.
func batteryShown(_ status: RemoteStatus, _ power: ComputerPower?) -> ComputerPower? {
    guard status.state == .online, let power, power.onBattery else { return nil }
    return power
}

extension ComputerPower {
    var low: Bool { percent < lowBattery }

    var label: String { "\(Int(percent.rounded()))%" }

    var symbol: String {
        switch percent {
        case ..<lowBattery: "battery.25percent"
        case ..<50: "battery.50percent"
        case ..<80: "battery.75percent"
        default: "battery.100percent"
        }
    }
}
