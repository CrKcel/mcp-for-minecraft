package crkcel.mcpForMinecraft.client.net;

import com.google.gson.JsonObject;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotSame;
import static org.junit.jupiter.api.Assertions.assertNull;

class ResponsesTest {
    @Test
    void errorWithoutCodeOmitsOptionalFields() {
        JsonObject error = Responses.error("req-1", "boom");
        assertEquals("error", error.get("type").getAsString());
        assertEquals("req-1", error.get("requestId").getAsString());
        assertEquals("boom", error.get("message").getAsString());
        assertFalse(error.has("code"));
    }

    @Test
    void errorIncludesCodeWhenProvided() {
        JsonObject error = Responses.error(null, "bad_request", "nope");
        assertEquals("bad_request", error.get("code").getAsString());
        assertEquals("nope", error.get("message").getAsString());
        assertFalse(error.has("requestId"));
        assertEquals("error", error.get("type").getAsString());
    }

    @Test
    void errorOmitsNullCode() {
        JsonObject error = Responses.error("req-2", null, "nope");
        assertFalse(error.has("code"));
        assertEquals("req-2", error.get("requestId").getAsString());
    }

    @Test
    void requestIdReadsOptionalField() {
        JsonObject message = new JsonObject();
        assertNull(Responses.requestId(message));
        message.addProperty("requestId", "abc");
        assertEquals("abc", Responses.requestId(message));
    }

    @Test
    void envelopesAreIndependent() {
        JsonObject first = Responses.error("a", "x");
        JsonObject second = Responses.error("b", "y");
        assertNotSame(first, second);
        assertEquals("a", first.get("requestId").getAsString());
        assertEquals("b", second.get("requestId").getAsString());
    }
}
