package crkcel.mcpForMinecraft.client.events;

import com.google.gson.JsonArray;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;

/**
 * Protocol writer for the game-event stream: envelope construction, the
 * per-connection stream/seq state and shared JSON helpers. Pure logic that the
 * {@code events} message family and its unit tests share.
 */
public final class EventProtocol {
    private EventProtocol() {
    }

    /**
     * Per-connection event stream state. The seq keeps growing across
     * reconfigurations, world switches and dimension changes; a new stream id
     * is only minted when a connection re-subscribes after reconnecting.
     */
    public static final class StreamState {
        private final String streamId;
        private long seq;

        public StreamState(String streamId) {
            this.streamId = streamId;
        }

        public String streamId() {
            return streamId;
        }

        public long seq() {
            return seq;
        }

        /** Allocates the next sequence number. Called on the client thread only. */
        public long nextSeq() {
            return ++seq;
        }

        public String cursor() {
            return EventProtocol.cursor(streamId, seq);
        }
    }

    public static String cursor(String streamId, long seq) {
        return streamId + ":" + seq;
    }

    /** Builds the unified event envelope broadcast to one subscribed connection. */
    public static JsonObject envelope(
            String streamId,
            long seq,
            long tick,
            String event,
            String dimension,
            JsonObject data) {
        JsonObject json = new JsonObject();
        json.addProperty("type", "event");
        json.addProperty("streamId", streamId);
        json.addProperty("seq", seq);
        json.addProperty("ts", System.currentTimeMillis());
        json.addProperty("tick", tick);
        json.addProperty("event", event);
        if (dimension == null) {
            json.add("dimension", JsonNull.INSTANCE);
        } else {
            json.addProperty("dimension", dimension);
        }
        json.add("data", data == null ? new JsonObject() : data);
        return json;
    }

    public static JsonObject sender(String name, String uuid) {
        JsonObject json = new JsonObject();
        json.addProperty("name", name);
        json.addProperty("uuid", uuid);
        return json;
    }

    public static JsonArray position(double x, double y, double z) {
        JsonArray array = new JsonArray();
        array.add(x);
        array.add(y);
        array.add(z);
        return array;
    }

    public static JsonObject regionJson(String id, int minX, int minY, int minZ, int maxX, int maxY, int maxZ) {
        JsonObject json = new JsonObject();
        json.addProperty("id", id);
        json.add("from", position(minX, minY, minZ));
        json.add("to", position(maxX, maxY, maxZ));
        return json;
    }
}
