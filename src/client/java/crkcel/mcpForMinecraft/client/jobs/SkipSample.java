package crkcel.mcpForMinecraft.client.jobs;

import com.google.gson.JsonObject;

public record SkipSample(String reason, int x, int y, int z, String block, String detail) {
    public JsonObject toJson() {
        JsonObject json = new JsonObject();
        json.addProperty("reason", reason);
        json.addProperty("x", x);
        json.addProperty("y", y);
        json.addProperty("z", z);
        if (block != null) {
            json.addProperty("block", block);
        }
        if (detail != null) {
            json.addProperty("detail", detail);
        }
        return json;
    }
}
