package crkcel.mcpForMinecraft.client.survival.task;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.survival.BaritoneCompat;
import crkcel.mcpForMinecraft.client.survival.JsonArgs;
import crkcel.mcpForMinecraft.client.util.Format;
import net.minecraft.client.player.LocalPlayer;
import org.java_websocket.WebSocket;

/** Baritone-driven walk for long or obstacle-heavy distances; arrival by distance. */
@SuppressWarnings("resource")
public final class BaritoneTask extends Task {
    final int targetX;
    final int targetY;
    final int targetZ;
    final double arriveRadius;
    private boolean issued;

    public BaritoneTask(TaskContext ctx, WebSocket connection, String requestId, JsonObject message) {
        super(ctx, connection, requestId, "walk",
                ctx.ticks() + JsonArgs.bounded(message, "timeoutTicks", WalkTask.DEFAULT_TICKS, WalkTask.MAX_TICKS));
        JsonArray pos = JsonArgs.requireArray(message, "target");
        if (pos.size() != 3) {
            throw new IllegalArgumentException("target must be [x, y, z]");
        }
        this.targetX = pos.get(0).getAsInt();
        this.targetY = pos.get(1).getAsInt();
        this.targetZ = pos.get(2).getAsInt();
        this.arriveRadius = Math.clamp(JsonArgs.doubleOr(message, "arriveRadius", 2.5), 0.5, 8);
    }

    @Override
    public String describe() {
        return "baritone path to " + targetX + " " + targetY + " " + targetZ;
    }

    @Override
    public boolean tick() {
        LocalPlayer player = ctx.mc().player;
        if (player == null) {
            sendResult("left_world", false, null);
            return true;
        }
        double dx = targetX - player.getX();
        double dz = targetZ - player.getZ();
        double horizontal = Math.sqrt(dx * dx + dz * dz);
        if (horizontal <= arriveRadius) {
            sendResult("arrived", true, null);
            return true;
        }
        if (expired()) {
            JsonObject data = new JsonObject();
            data.addProperty("distanceRemaining", Format.round(horizontal, 2));
            sendResult("timeout", false, data);
            return true;
        }
        if (!issued) {
            issued = true;
            if (!BaritoneCompat.pathNear(targetX, targetY, targetZ, 1)) {
                sendResult("baritone_unavailable", false, null);
                return true;
            }
        }
        return false;
    }

    @Override
    public void interrupt() {
        BaritoneCompat.stop();
    }
}
