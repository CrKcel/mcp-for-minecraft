package crkcel.mcpForMinecraft.client.survival.task;

import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.survival.JsonArgs;
import crkcel.mcpForMinecraft.client.survival.SurvivalActions;
import crkcel.mcpForMinecraft.client.util.Format;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.world.entity.Entity;
import org.java_websocket.WebSocket;

import java.util.UUID;

/** Follows an entity, keeping within arriveRadius until the duration expires. */
@SuppressWarnings("resource")
public final class FollowTask extends Task {
    public static final int DEFAULT_TICKS = 200;
    public static final int MAX_TICKS = 2400;

    final UUID targetId;
    final double arriveRadius;
    final boolean sprint;
    private Entity target;

    public FollowTask(TaskContext ctx, WebSocket connection, String requestId, JsonObject message) {
        super(ctx, connection, requestId, "follow",
                ctx.ticks() + JsonArgs.bounded(message, "durationTicks", DEFAULT_TICKS, MAX_TICKS));
        Entity resolved = ctx.resolveEntity(message);
        if (resolved == ctx.mc().player) {
            throw new IllegalArgumentException("cannot follow yourself");
        }
        this.target = resolved;
        this.targetId = resolved.getUUID();
        this.arriveRadius = Math.clamp(JsonArgs.doubleOr(message, "arriveRadius", 2.5), 1, 16);
        this.sprint = JsonArgs.flag(message, "sprint", true);
    }

    @Override
    public String describe() {
        return "following " + (target == null ? targetId : target.getName().getString());
    }

    @Override
    public boolean tick() {
        var mc = ctx.mc();
        LocalPlayer player = mc.player;
        var level = mc.level;
        if (player == null || level == null) {
            sendResult("left_world", false, null);
            return true;
        }
        if (target == null || !target.isAlive() || target.level() != level) {
            target = level.getEntity(targetId);
            if (target == null) {
                sendResult("target_lost", false, null);
                return true;
            }
        }
        double distance = player.distanceTo(target);
        if (expired()) {
            JsonObject data = new JsonObject();
            data.addProperty("distance", Format.round(distance, 2));
            sendResult("duration", true, data);
            return true;
        }
        if (distance > arriveRadius) {
            double dx = target.getX() - player.getX();
            double dz = target.getZ() - player.getZ();
            SurvivalActions.faceYaw(player, Math.toDegrees(Math.atan2(-dx, dz)));
            player.setXRot(0);
            ctx.keys().apply(mc, true, false, false, false,
                    player.horizontalCollision && player.onGround(),
                    false, sprint && distance > 5);
        } else {
            ctx.keys().apply(mc, false, false, false, false, false, false, false);
            SurvivalActions.lookAt(player, target.getX(), target.getEyeY(), target.getZ());
        }
        return false;
    }
}
