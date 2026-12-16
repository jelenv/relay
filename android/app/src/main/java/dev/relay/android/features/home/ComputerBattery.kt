package dev.relay.android.features.home

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.dp
import dev.relay.android.remote.client.LinkState
import dev.relay.android.remote.client.RemoteStatus
import dev.relay.android.remote.model.ComputerPower
import dev.relay.android.ui.Icon
import dev.relay.android.ui.Text
import dev.relay.android.ui.theme.RelayTheme
import io.github.lyxnx.compose.ui.tablericons.TablerIcons
import io.github.lyxnx.compose.ui.tablericons.outline.Battery1
import io.github.lyxnx.compose.ui.tablericons.outline.Battery2
import io.github.lyxnx.compose.ui.tablericons.outline.Battery3
import io.github.lyxnx.compose.ui.tablericons.outline.Battery4
import kotlin.math.roundToInt

/** Below this the computer may sleep on battery (electron/app/keep-awake.ts batteryFloor). */
private const val LOW_BATTERY = 20

/** Plugged in says nothing; the battery shows only while it runs the computer, and only while connected. */
internal fun batteryShown(status: RemoteStatus, power: ComputerPower?): ComputerPower? =
    power?.takeIf { status.state == LinkState.Online && it.onBattery }

internal fun ComputerPower.low() = percent < LOW_BATTERY

internal fun ComputerPower.label() = "${percent.roundToInt()}%"

/** The battery's level and percent, by the computer's name. */
@Composable
internal fun BatteryLevel(power: ComputerPower, style: TextStyle) {
    val c = RelayTheme.colors
    val tint = if (power.low()) c.warning else c.inkFaint
    val icon = when {
        power.low() -> TablerIcons.Outline.Battery1
        power.percent < 50 -> TablerIcons.Outline.Battery2
        power.percent < 80 -> TablerIcons.Outline.Battery3
        else -> TablerIcons.Outline.Battery4
    }
    Row(horizontalArrangement = Arrangement.spacedBy(3.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, tint = tint, size = 16.dp)
        Text(power.label(), Modifier, style = style, color = tint, maxLines = 1)
    }
}
