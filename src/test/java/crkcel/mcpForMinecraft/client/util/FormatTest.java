package crkcel.mcpForMinecraft.client.util;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

class FormatTest {
    @Test
    void roundKeepsRequestedDecimals() {
        assertEquals(1.23, Format.round(1.23456, 2));
        assertEquals(1.235, Format.round(1.23456, 3));
        assertEquals(3.0, Format.round(2.5, 0));
        assertEquals(-1.23, Format.round(-1.23456, 2));
    }

    @Test
    void describePrefersMessageAndFallsBackToClassName() {
        assertEquals("boom", Format.describe(new IllegalStateException("boom")));
        assertEquals("IllegalStateException", Format.describe(new IllegalStateException()));
    }

    @Test
    void chunkKeyPacksCoordinatesWithoutCollisions() {
        assertEquals(0L, Format.chunkKey(0, 0));
        assertNotEquals(Format.chunkKey(1, 0), Format.chunkKey(0, 1));
        assertEquals(-1L, Format.chunkKey(-1, -1));

        long key = Format.chunkKey(123, -456);
        assertEquals(123, (int) (key >> 32));
        assertEquals(-456, (int) key);
    }

    @Test
    void chunkKeyIsInjectiveForExtremeValues() {
        assertEquals(Format.chunkKey(Integer.MIN_VALUE, 0), Format.chunkKey(Integer.MIN_VALUE, 0));
        assertNotEquals(Format.chunkKey(Integer.MIN_VALUE, 0), Format.chunkKey(Integer.MAX_VALUE, 0));
        assertNotEquals(Format.chunkKey(0, Integer.MIN_VALUE), Format.chunkKey(0, Integer.MAX_VALUE));
    }
}
