package dev.relay.android.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.relay.android.ui.theme.RelayTheme

/**
 * Relay's ribbon R with its folds shaded, tinted to the accent the way the desktop's
 * src/lib/relay-icon.ts does. A flat one-colour cut of the ribbon reads as a scribble.
 */
@Composable
fun RelayMark(modifier: Modifier = Modifier, size: Dp = 28.dp, accent: Color = RelayTheme.colors.accent) {
    val folds = remember(accent) { RIBBON.map { it.tinted(accent) } }
    Canvas(modifier.size(size).semantics { contentDescription = "Relay" }) {
        scale(this.size.minDimension / VIEWPORT, pivot = Offset.Zero) {
            translate(-CROP_X, -CROP_Y) {
                folds.forEach { (path, brush) -> drawPath(path, brush) }
            }
        }
    }
}

/** One fold of the ribbon: its outline and the gradient that shades it, as in assets/relay-mark.svg. */
private class Fold(d: String, val from: Offset, val to: Offset, val stops: List<Pair<Float, Long>>) {
    private val path: Path = PathParser().parsePathString(d).toPath()

    fun tinted(accent: Color): Pair<Path, Brush> {
        val colors = stops.map { (at, rgb) -> at to tint(Color(0xFF000000 or rgb), accent) }
        return path to Brush.linearGradient(*colors.toTypedArray(), start = from, end = to)
    }
}

// Each stop keeps its original lightness but takes the accent's hue, so the folds survive any theme.
private const val PIVOT = 0.62f

private fun tint(stop: Color, accent: Color): Color {
    val original = stop.luminance()
    return if (original >= PIVOT) mix(Color.White, accent, minOf(0.92f, (original - PIVOT) * 2.6f))
    else mix(Color.Black, accent, minOf(0.45f, (PIVOT - original) * 1.6f))
}

/** [amount] of [a] over [b] in plain sRGB, like the desktop's mix(); Compose's lerp goes through Oklab. */
private fun mix(a: Color, b: Color, amount: Float) =
    Color(a.red * amount + b.red * (1 - amount), a.green * amount + b.green * (1 - amount), a.blue * amount + b.blue * (1 - amount))

// The R spans about 115..505 × 64..507 in the source's coordinates; crop to a square around it.
private const val VIEWPORT = 460f
private const val CROP_X = 79.5f
private const val CROP_Y = 55.5f

private val RIBBON = listOf(
    Fold(
        "M115,64C180,120 231,202 256,294C272,350 274,396 254,420C247,429 235,432 222,426C245,410 241,360 234,316C221,230 182,136 115,64Z",
        Offset(179f, 144f), Offset(257f, 414f),
        listOf(0f to 0xF0EDFF, 0.29f to 0xD5CEF6, 0.39f to 0x7A719D, 0.48f to 0xE4DEFF, 0.78f to 0xC6BCF1, 1f to 0x8B7FC0),
    ),
    Fold(
        "M117,278C109,257 119,238 141,227L173,239C150,246 141,258 148,281C157,315 180,354 207,385C226,407 238,418 254,420C244,434 229,435 214,429C186,417 157,381 137,343C123,316 116,294 117,278Z",
        Offset(154f, 245f), Offset(216f, 430f),
        listOf(0f to 0x766E96, 0.22f to 0xC6C0E8, 0.48f to 0xF0EDFF, 1f to 0xD3CAF7),
    ),
    Fold(
        "M404,303C392,316 348,306 320,314C311,317 334,334 352,347C387,373 429,400 459,426C485,448 505,471 504,487C504,496 498,503 490,507C499,497 502,488 495,477C482,458 453,442 420,422C382,398 346,376 318,352C296,333 279,318 288,303C298,286 327,280 350,282C371,284 391,294 404,303Z",
        Offset(301f, 300f), Offset(490f, 470f),
        listOf(0f to 0xDCD5FA, 0.32f to 0xC6BAF5, 0.72f to 0xA495E4, 1f to 0x8C7CD3),
    ),
    Fold(
        "M404,303C392,316 348,306 320,314C312,316 320,325 330,333C317,331 297,321 288,312C283,297 307,281 333,281C360,280 388,292 404,303Z",
        Offset(352f, 283f), Offset(330f, 322f),
        listOf(0f to 0x74698F, 0.49f to 0xB4A9D8, 1f to 0xDCD5FA),
    ),
    Fold(
        "M117,278C109,251 119,227 145,217C174,205 211,207 245,214C296,224 350,244 387,263C405,273 414,287 404,303C375,287 340,272 302,260C261,247 225,239 195,240C157,239 132,254 117,278Z",
        Offset(177f, 214f), Offset(370f, 299f),
        listOf(0f to 0xF3F0FF, 0.56f to 0xE2DAFF, 1f to 0xC8BDF3),
    ),
)
