package crkcel.mcpForMinecraft.client.net;

import com.google.gson.JsonObject;

/**
 * Protocol envelope helpers shared by every service. Kept apart from the
 * transport class so services depend on a tiny protocol module instead of the
 * WebSocket server.
 */
public final class Responses {
    private Responses() {
    }

    public static JsonObject error(String requestId, String message) {
        return error(requestId, null, message);
    }

    public static JsonObject error(String requestId, String code, String message) {
        JsonObject error = new JsonObject();
        error.addProperty("type", "error");
        if (requestId != null) {
            error.addProperty("requestId", requestId);
        }
        if (code != null) {
            error.addProperty("code", code);
        }
        error.addProperty("message", message);
        return error;
    }

    public static String requestId(JsonObject message) {
        return message.has("requestId") ? message.get("requestId").getAsString() : null;
    }
}
