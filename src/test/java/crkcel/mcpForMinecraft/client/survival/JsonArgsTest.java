package crkcel.mcpForMinecraft.client.survival;

import com.google.gson.JsonArray;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class JsonArgsTest {
    private static JsonObject sample() {
        JsonObject message = new JsonObject();
        message.addProperty("text", "hello");
        message.add("explicitNull", JsonNull.INSTANCE);
        message.addProperty("integer", 7);
        message.addProperty("decimal", 1.5);
        message.addProperty("notANumber", "abc");
        message.addProperty("truth", true);
        message.addProperty("negative", -4);
        return message;
    }

    @Test
    void stringReadsValuesAndTreatsNullAsAbsent() {
        JsonObject message = sample();
        assertEquals("hello", JsonArgs.string(message, "text"));
        assertNull(JsonArgs.string(message, "explicitNull"));
        assertNull(JsonArgs.string(message, "missing"));
    }

    @Test
    void flagFallsBackForMissingOrNull() {
        JsonObject message = sample();
        assertTrue(JsonArgs.flag(message, "truth", false));
        assertTrue(JsonArgs.flag(message, "missing", true));
        assertFalse(JsonArgs.flag(message, "missing", false));
        assertTrue(JsonArgs.flag(message, "explicitNull", true));
    }

    @Test
    void intOrReadsNumbersAndFallsBack() {
        JsonObject message = sample();
        assertEquals(7, JsonArgs.intOr(message, "integer", 0));
        assertEquals(5, JsonArgs.intOr(message, "missing", 5));
        assertEquals(5, JsonArgs.intOr(message, "explicitNull", 5));
        IllegalArgumentException error =
                assertThrows(IllegalArgumentException.class, () -> JsonArgs.intOr(message, "notANumber", 0));
        assertEquals("'notANumber' must be an integer", error.getMessage());
    }

    @Test
    void doubleOrReadsNumbersAndFallsBack() {
        JsonObject message = sample();
        assertEquals(1.5, JsonArgs.doubleOr(message, "decimal", 0));
        assertEquals(2.5, JsonArgs.doubleOr(message, "missing", 2.5));
        IllegalArgumentException error =
                assertThrows(IllegalArgumentException.class, () -> JsonArgs.doubleOr(message, "notANumber", 0));
        assertEquals("'notANumber' must be a number", error.getMessage());
    }

    @Test
    void boundedClampsToAtLeastOneAndAtMostMax() {
        JsonObject message = sample();
        assertEquals(7, JsonArgs.bounded(message, "integer", 5, 10));
        assertEquals(5, JsonArgs.bounded(message, "missing", 5, 10));
        assertEquals(1, JsonArgs.bounded(message, "negative", 5, 10));
        assertEquals(3, JsonArgs.bounded(message, "integer", 5, 3));
    }

    @Test
    void requireArrayRejectsMissingAndNonArrayValues() {
        JsonObject message = sample();
        message.add("list", new JsonArray());
        assertEquals(0, JsonArgs.requireArray(message, "list").size());
        assertEquals("missing 'nope' array",
                assertThrows(IllegalArgumentException.class, () -> JsonArgs.requireArray(message, "nope")).getMessage());
        assertEquals("missing 'text' array",
                assertThrows(IllegalArgumentException.class, () -> JsonArgs.requireArray(message, "text")).getMessage());
    }

    @Test
    void requireArrayReturnsTheSameElements() {
        JsonObject message = new JsonObject();
        JsonArray array = new JsonArray();
        array.add(1);
        array.add(2);
        message.add("values", array);
        JsonArray read = JsonArgs.requireArray(message, "values");
        assertEquals(2, read.size());
        assertArrayEquals(new int[]{1, 2}, new int[]{read.get(0).getAsInt(), read.get(1).getAsInt()});
    }
}
