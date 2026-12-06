package crkcel.mcpForMinecraft.client.survival.task;

import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.survival.JsonArgs;
import crkcel.mcpForMinecraft.client.survival.SurvivalActions;
import crkcel.mcpForMinecraft.client.util.Format;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.LivingEntity;
import org.java_websocket.WebSocket;

import java.util.UUID;

/** Melee combat: approach on demand, attack when the cooldown bar is charged. */
@SuppressWarnings("resource")
public final class AttackTask extends Task {
    public static final int DEFAULT_TICKS = 200;
    public static final int MAX_TICKS = 600;
    private static final double ATTACK_REACH = 3.0;

    final UUID targetId;
    final int maxSwings;
    final boolean sprint;
    final boolean crit;
    final boolean approach;
    private Entity target;
    private int swings;
    private long lastSwingTick = Long.MIN_VALUE;
    private boolean waitingForFall;

    public AttackTask(TaskContext ctx, WebSocket connection, String requestId, JsonObject message) {
        super(ctx, connection, requestId, "attack",
                ctx.ticks() + JsonArgs.bounded(message, "timeoutTicks", DEFAULT_TICKS, MAX_TICKS));
        Entity resolved = ctx.resolveEntity(message);
        if (!(resolved instanceof LivingEntity)) {
            throw new IllegalArgumentException("attack target must be a living entity");
        }
        this.target = resolved;
        this.targetId = resolved.getUUID();
        this.maxSwings = JsonArgs.bounded(message, "swings", 8, 64);
        this.sprint = JsonArgs.flag(message, "sprint", false);
        this.crit = JsonArgs.flag(message, "crit", true);
        this.approach = JsonArgs.flag(message, "approach", true);
    }

    @Override
    public String describe() {
        return "attacking " + target.getName().getString() + " (" + swings + "/" + maxSwings + " swings)";
    }

    @Override
    public boolean tick() {
        var mc = ctx.mc();
        var player = mc.player;
        var level = mc.level;
        var gameMode = mc.gameMode;
        if (player == null || level == null || gameMode == null) {
            sendResult("left_world", false, null);
            return true;
        }
        if (target == null || !target.isAlive() || target.level() != level) {
            target = level.getEntity(targetId);
            if (target == null) {
                JsonObject data = new JsonObject();
                data.addProperty("swings", swings);
                sendResult("target_dead", true, data);
                return true;
            }
        }
        LivingEntity living = (LivingEntity) target;
        if (living.isDeadOrDying()) {
            JsonObject data = new JsonObject();
            data.addProperty("swings", swings);
            sendResult("target_dead", true, data);
            return true;
        }
        if (swings >= maxSwings) {
            JsonObject data = new JsonObject();
            data.addProperty("swings", swings);
            data.addProperty("targetHealth", Format.round(living.getHealth(), 2));
            sendResult("done", true, data);
            return true;
        }
        if (expired()) {
            JsonObject data = new JsonObject();
            data.addProperty("swings", swings);
            data.addProperty("targetHealth", Format.round(living.getHealth(), 2));
            sendResult("timeout", false, data);
            return true;
        }
        double distance = player.distanceTo(living);
        if (approach && distance > ATTACK_REACH) {
            double dx = living.getX() - player.getX();
            double dz = living.getZ() - player.getZ();
            SurvivalActions.faceYaw(player, Math.toDegrees(Math.atan2(-dx, dz)));
            player.setXRot(0);
            ctx.keys().apply(mc, true, false, false, false,
                    player.horizontalCollision && player.onGround(), false, sprint);
            return false;
        }
        ctx.keys().apply(mc, false, false, false, false, false, false, false);
        SurvivalActions.lookAt(player, living.getX(), living.getEyeY(), living.getZ());
        if (player.getAttackStrengthScale(0.5f) < 0.9f || ctx.ticks() - lastSwingTick < 10) {
            return false;
        }
        if (crit && !player.isInWater()) {
            if (!waitingForFall) {
                if (player.onGround()) {
                    waitingForFall = true;
                    ctx.keys().apply(mc, false, false, false, false, true, false, false);
                    return false;
                }
            } else if (player.onGround() || player.fallDistance <= 0) {
                return false;
            }
        }
        gameMode.attack(player, living);
        player.swing(InteractionHand.MAIN_HAND);
        swings++;
        lastSwingTick = ctx.ticks();
        waitingForFall = false;
        return false;
    }
}
