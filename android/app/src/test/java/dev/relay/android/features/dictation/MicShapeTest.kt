package dev.relay.android.features.dictation

import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class MicShapeTest {
    @Test
    fun aMicNotYetMeasuredHasAnEmptyOutline() {
        val outline = micShape { 0.5f }.createOutline(Size.Zero, LayoutDirection.Ltr, Density(2.625f))

        assertTrue(outline.bounds.isEmpty)
    }

    @Test
    fun anIdleMicUsesARoundedOutlineAndBloomsIntoAGenericPath() {
        val size = Size(108f, 108f)
        val density = Density(3f)

        val idle = micShape { 0f }.createOutline(size, LayoutDirection.Ltr, density)
        val live = micShape { 0.5f }.createOutline(size, LayoutDirection.Ltr, density)

        assertTrue(idle is Outline.Rounded)
        assertTrue(live is Outline.Generic)
    }
}
