package crkcel.mcpForMinecraft.client.survival;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;

/** Defensive JSON argument readers shared by the survival and session services. */
public final class JsonArgs {
    private JsonArgs() {
    }

    public static String string(JsonObject message, String key) {
        return message.has(key) && !message.get(key).isJsonNull()
                ? message.get(key).getAsString()
                : null;
    }

    public static boolean flag(JsonObject message, String key, boolean fallback) {
        return message.has(key) && !message.get(key).isJsonNull()
                ? message.get(key).getAsBoolean()
                : fallback;
    }

    public static int intOr(JsonObject message, String key, int fallback) {
        try {
            return message.has(key) && message.get(key).isJsonPrimitive()
                    ? message.get(key).getAsInt()
                    : fallback;
        } catch (RuntimeException e) {
            throw new IllegalArgumentException("'" + key + "' must be an integer");
        }
    }

    public static double doubleOr(JsonObject message, String key, double fallback) {
        try {
            return message.has(key) && message.get(key).isJsonPrimitive()
                    ? message.get(key).getAsDouble()
                    : fallback;
        } catch (RuntimeException e) {
            throw new IllegalArgumentException("'" + key + "' must be a number");
        }
    }

    public static int bounded(JsonObject message, String key, int fallback, int max) {
        return Math.clamp(intOr(message, key, fallback), 1, max);
    }

    public static JsonArray requireArray(JsonObject message, String key) {
        if (!message.has(key) || !message.get(key).isJsonArray()) {
            throw new IllegalArgumentException("missing '" + key + "' array");
        }
        return message.getAsJsonArray(key);
    }
}
