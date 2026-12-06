package crkcel.mcpForMinecraft.client.survival.task;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.survival.JsonArgs;
import crkcel.mcpForMinecraft.client.survival.SurvivalActions;
import crkcel.mcpForMinecraft.client.util.Format;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.world.phys.Vec3;
import org.java_websocket.WebSocket;

/** Native steering walk: face the target, walk forward, jump one-block steps. */
public final class WalkTask extends Task {
    public static final int DEFAULT_TICKS = 600;
    public static final int MAX_TICKS = 2400;

    final double targetX;
    final double targetY;
    final double targetZ;
    final double arriveRadius;
    final boolean sprint;
    final boolean sneak;
    final boolean allowJump;
    private Vec3 lastPosition;
    private long lastProgressTick = -10;
    private int stuckChecks;
    private long jumpAssistUntil = Long.MIN_VALUE;
    private final String describe;

    public WalkTask(TaskContext ctx, WebSocket connection, String requestId, JsonObject message) {
        super(ctx, connection, requestId, "walk",
                ctx.ticks() + JsonArgs.bounded(message, "timeoutTicks", DEFAULT_TICKS, MAX_TICKS));
        JsonArray pos = JsonArgs.requireArray(message, "target");
        if (pos.size() != 3) {
            throw new IllegalArgumentException("target must be [x, y, z]");
        }
        this.targetX = pos.get(0).getAsDouble();
        this.targetY = pos.get(1).getAsDouble();
        this.targetZ = pos.get(2).getAsDouble();
        this.arriveRadius = Math.clamp(JsonArgs.doubleOr(message, "arriveRadius", 1.2), 0.5, 8);
        this.sprint = JsonArgs.flag(message, "sprint", false);
        this.sneak = JsonArgs.flag(message, "sneak", false);
        this.allowJump = JsonArgs.flag(message, "jump", true);
        this.describe = "walk to " + (int) targetX + " " + (int) targetY + " " + (int) targetZ;
    }

    @Override
    public String describe() {
        return describe;
    }

    @Override
    public boolean tick() {
        var mc = ctx.mc();
        LocalPlayer player = mc.player;
        if (player == null) {
            sendResult("left_world", false, null);
            return true;
        }
        double dx = targetX - player.getX();
        double dy = targetY - player.getY();
        double dz = targetZ - player.getZ();
        double horizontal = Math.sqrt(dx * dx + dz * dz);
        if (horizontal <= arriveRadius) {
            JsonObject data = new JsonObject();
            data.addProperty("distanceRemaining", Format.round(horizontal, 2));
            data.addProperty("yOffset", Format.round(dy, 2));
            sendResult("arrived", true, data);
            return true;
        }
        if (expired()) {
            JsonObject data = new JsonObject();
            data.addProperty("distanceRemaining", Format.round(horizontal, 2));
            sendResult("timeout", false, data);
            return true;
        }
        // Progress check every 10 ticks: without movement, arm jump assist, then fail.
        if (ctx.ticks() - lastProgressTick >= 10) {
            lastProgressTick = ctx.ticks();
            if (lastPosition != null && player.position().distanceTo(lastPosition) < 0.25) {
                stuckChecks++;
            } else {
                stuckChecks = 0;
            }
            lastPosition = player.position();
            if (stuckChecks >= 3) {
                jumpAssistUntil = ctx.ticks() + 10;
            }
            if (stuckChecks >= 8) {
                JsonObject data = new JsonObject();
                data.addProperty("distanceRemaining", Format.round(horizontal, 2));
                data.addProperty("hint",
                        "No progress for ~4s; the route is likely blocked by terrain, a wall or water. "
                                + "Use dig_block, place_block, or the Baritone engine for obstacles.");
                sendResult("stuck", false, data);
                return true;
            }
        }
        SurvivalActions.faceYaw(player, Math.toDegrees(Math.atan2(-dx, dz)));
        player.setXRot((float) Math.clamp(-Math.toDegrees(Math.atan2(dy, horizontal)), -60, 60));
        boolean collided = player.horizontalCollision;
        boolean wantJump = allowJump
                && (ctx.ticks() < jumpAssistUntil
                        || (collided && player.onGround())
                        || (player.isInWater() && player.isUnderWater()));
        ctx.keys().apply(mc, true, false, false, false, wantJump, sneak,
                sprint && horizontal > 3 && !collided && !sneak);
        return false;
    }
}
