package crkcel.mcpForMinecraft.client.events;

import com.google.gson.JsonObject;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

class EventProtocolTest {
    @Test
    void seqStartsAtOneAndGrows() {
        EventProtocol.StreamState stream = new EventProtocol.StreamState("s1");
        assertEquals(0, stream.seq());
        assertEquals(1, stream.nextSeq());
        assertEquals(2, stream.nextSeq());
        assertEquals(2, stream.seq());
    }

    @Test
    void reconfigurationDoesNotResetSeq() {
        EventProtocol.StreamState stream = new EventProtocol.StreamState("s1");
        stream.nextSeq();
        stream.nextSeq();
        // A reconfigure would reuse the same StreamState; seq must keep growing.
        assertEquals(3, stream.nextSeq());
    }

    @Test
    void streamsAreIndependent() {
        EventProtocol.StreamState first = new EventProtocol.StreamState("a");
        EventProtocol.StreamState second = new EventProtocol.StreamState("b");
        first.nextSeq();
        first.nextSeq();
        assertEquals(1, second.nextSeq());
        assertEquals("a:2", first.cursor());
        assertEquals("b:1", second.cursor());
    }

    @Test
    void cursorFormatJoinsStreamAndSeq() {
        assertEquals("stream-42:7", EventProtocol.cursor("stream-42", 7));
        assertEquals("s:0", new EventProtocol.StreamState("s").cursor());
    }

    @Test
    void envelopeCarriesAllFields() {
        JsonObject data = new JsonObject();
        data.addProperty("text", "hi");
        JsonObject envelope = EventProtocol.envelope("s1", 3, 555, "chat", "minecraft:overworld", data);
        assertEquals("event", envelope.get("type").getAsString());
        assertEquals("s1", envelope.get("streamId").getAsString());
        assertEquals(3, envelope.get("seq").getAsLong());
        assertEquals(555, envelope.get("tick").getAsLong());
        assertEquals("chat", envelope.get("event").getAsString());
        assertEquals("minecraft:overworld", envelope.get("dimension").getAsString());
        assertTrue(envelope.has("ts"));
        assertEquals("hi", envelope.getAsJsonObject("data").get("text").getAsString());
    }

    @Test
    void envelopeAllowsNullDimensionAndData() {
        JsonObject envelope = EventProtocol.envelope("s1", 1, 1, "world_leave", null, null);
        assertTrue(envelope.get("dimension").isJsonNull());
        assertNotNull(envelope.getAsJsonObject("data"));
        assertFalse(envelope.getAsJsonObject("data").has("x"));
    }

    @Test
    void senderAndPositionHelpers() {
        JsonObject sender = EventProtocol.sender("Alice", "uuid-1");
        assertEquals("Alice", sender.get("name").getAsString());
        assertEquals("uuid-1", sender.get("uuid").getAsString());
        assertEquals(3, EventProtocol.position(1.5, 2.0, -3.25).size());
    }
}
