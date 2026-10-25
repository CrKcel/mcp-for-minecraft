package crkcel.mcpForMinecraft.client.survival;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.net.McpWebSocketServer;
import crkcel.mcpForMinecraft.client.util.GamePauseGuard;
import net.minecraft.client.KeyMapping;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.network.protocol.game.ServerboundSetCarriedItemPacket;
import net.minecraft.util.Mth;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.InteractionResult;
import net.minecraft.world.effect.MobEffectInstance;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.entity.monster.Enemy;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.phys.BlockHitResult;
import net.minecraft.world.phys.EntityHitResult;
import net.minecraft.world.phys.Vec3;
import org.java_websocket.WebSocket;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * Survival-mode toolkit driven from the MCP bridge: movement (native steering, or
 * optional Baritone), melee combat, block digging/placing/interaction and item use.
 * One sustained task (walk/follow/attack/dig/useItem) runs at a time — submitting a
 * new one cancels the previous — while instant operations (look, place, interact,
 * inventory) never queue. Everything runs on the client thread.
 */
public final class SurvivalService {
    private static final int DEFAULT_WALK_TICKS = 600;
    private static final int MAX_WALK_TICKS = 2400;
    private static final int DEFAULT_ATTACK_TICKS = 200;
    private static final int MAX_ATTACK_TICKS = 600;
    private static final int DEFAULT_DIG_TICKS = 400;
    private static final int MAX_DIG_TICKS = 1200;
    private static final int DEFAULT_USE_TICKS = 60;
    private static final int MAX_USE_TICKS = 600;
    private static final int DEFAULT_FOLLOW_TICKS = 200;
    private static final int MAX_FOLLOW_TICKS = 2400;
    private static final int MAX_SCAN_RADIUS = 96;
    private static final int MAX_SCAN_RESULTS = 100;
    /** Beyond this the "auto" engine prefers Baritone; native steering is for line-of-sight. */
    private static final double BARITONE_AUTO_DISTANCE = 48;
    private static final double ATTACK_REACH = 3.0;
    private static final float MAX_YAW_STEP = 50.0f;

    private final Minecraft mc;
    private final McpWebSocketServer ws;
    private final GamePauseGuard pauseGuard;
    private final Keys keys = new Keys();
    private Task task;
    private long ticks;

    public SurvivalService(Minecraft mc, McpWebSocketServer ws, GamePauseGuard pauseGuard) {
        this.mc = mc;
        this.ws = ws;
        this.pauseGuard = pauseGuard;
    }

    public void handle(WebSocket connection, JsonObject message) {
        String requestId = message.has("requestId") && !message.get("requestId").isJsonNull()
                ? message.get("requestId").getAsString()
                : null;
        String op = string(message, "op");
        mc.execute(() -> run(connection, requestId, op, message));
    }

    private void run(WebSocket connection, String requestId, String op, JsonObject message) {
        if (op == null || op.isBlank()) {
            ws.send(connection, McpWebSocketServer.error(requestId, "invalid_survival_op", "missing 'op'"));
            return;
        }
        LocalPlayer player = mc.player;
        if (player == null || mc.level == null) {
            ws.send(connection, McpWebSocketServer.error(requestId, "no_world", "no world is loaded"));
            return;
        }
        try {
            switch (op) {
                case "state" -> ws.send(connection, stateResult(requestId));
                case "scan" -> ws.send(connection, scanResult(requestId, message));
                case "inventory" -> {
                    JsonObject result = new JsonObject();
                    result.addProperty("type", "survivalInventoryResult");
                    if (requestId != null) {
                        result.addProperty("requestId", requestId);
                    }
                    result.add("inventory", InventoryAdapter.describeInventory(mc));
                    ws.send(connection, result);
                }
                case "inventoryAction" -> {
                    JsonObject payload = InventoryAdapter.runAction(mc, message);
                    payload.addProperty("type", "survivalActionResult");
                    if (requestId != null) {
                        payload.addProperty("requestId", requestId);
                    }
                    ws.send(connection, payload);
                }
                case "look" -> look(connection, requestId, message);
                case "place" -> place(connection, requestId, message);
                case "interactBlock" -> interactBlock(connection, requestId, message);
                case "interactEntity" -> interactEntity(connection, requestId, message);
                case "stop" -> {
                    String cancelled = cancelTask("stopped");
                    JsonObject result = actionResult(requestId, "stop");
                    result.addProperty("cancelledAction", cancelled == null ? "" : cancelled);
                    ws.send(connection, result);
                }
                case "walk" -> startWalk(connection, requestId, message);
                case "follow" -> startTask(new FollowTask(connection, requestId, message));
                case "attack" -> startTask(new AttackTask(connection, requestId, message));
                case "dig" -> startTask(new DigTask(connection, requestId, message));
                case "useItem" -> startTask(new UseItemTask(connection, requestId, message));
                default -> ws.send(connection, McpWebSocketServer.error(
                        requestId, "unknown_survival_op", "unknown op '" + op + "'"));
            }
        } catch (IllegalArgumentException e) {
            ws.send(connection, McpWebSocketServer.error(requestId, "invalid_survival_args", e.getMessage()));
        } catch (RuntimeException e) {
            ws.send(connection, McpWebSocketServer.error(
                    requestId, "survival_failed",
                    e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()));
        }
    }

    private void startWalk(WebSocket connection, String requestId, JsonObject message) {
        String engine = string(message, "engine");
        boolean wantBaritone;
        if (engine == null || "auto".equals(engine)) {
            JsonArray target = message.getAsJsonArray("target");
            double dx = target.get(0).getAsDouble() - mc.player.getX();
            double dz = target.get(2).getAsDouble() - mc.player.getZ();
            wantBaritone = Math.sqrt(dx * dx + dz * dz) > BARITONE_AUTO_DISTANCE;
        } else if ("baritone".equals(engine)) {
            wantBaritone = true;
        } else if ("native".equals(engine)) {
            wantBaritone = false;
        } else {
            throw new IllegalArgumentException("engine must be auto, native or baritone");
        }
        if (wantBaritone) {
            if (!BaritoneCompat.available()) {
                if ("baritone".equals(engine)) {
                    throw new IllegalArgumentException(
                            "Baritone is not installed; install it as a companion mod or use engine \"native\"");
                }
                startTask(new WalkTask(connection, requestId, message));
                return;
            }
            startTask(new BaritoneTask(connection, requestId, message,
                    bounded(message, "timeoutTicks", DEFAULT_WALK_TICKS, MAX_WALK_TICKS)));
            return;
        }
        startTask(new WalkTask(connection, requestId, message));
    }

    // ---------------------------------------------------------------- state

    private JsonObject stateResult(String requestId) {
        LocalPlayer player = mc.player;
        JsonObject json = new JsonObject();
        json.addProperty("type", "survivalStateResult");
        if (requestId != null) {
            json.addProperty("requestId", requestId);
        }
        json.addProperty("health", round(player.getHealth()));
        json.addProperty("maxHealth", player.getMaxHealth());
        json.addProperty("food", player.getFoodData().getFoodLevel());
        json.addProperty("saturation", round(player.getFoodData().getSaturationLevel()));
        json.addProperty("air", player.getAirSupply());
        json.addProperty("maxAir", player.getMaxAirSupply());
        json.addProperty("xpLevel", player.experienceLevel);
        json.addProperty("xpProgress", round(player.experienceProgress));
        json.addProperty("gameMode", mc.gameMode.getPlayerMode().getName());
        json.addProperty("armor", player.getArmorValue());
        json.addProperty("selectedSlot", player.getInventory().getSelectedSlot());
        json.add("held", InventoryAdapter.itemJson(player.getInventory().getSelectedItem()));
        Vec3 velocity = player.getDeltaMovement();
        JsonObject motion = new JsonObject();
        motion.addProperty("x", round(velocity.x));
        motion.addProperty("y", round(velocity.y));
        motion.addProperty("z", round(velocity.z));
        json.add("velocity", motion);
        json.addProperty("onGround", player.onGround());
        json.addProperty("inWater", player.isInWater());
        json.addProperty("onFire", player.isOnFire());
        JsonArray effects = new JsonArray();
        for (MobEffectInstance effect : player.getActiveEffects()) {
            JsonObject entry = new JsonObject();
            entry.addProperty("id", effect.getEffect().unwrapKey()
                    .map(key -> key.identifier().toString()).orElse("unknown"));
            entry.addProperty("amplifier", effect.getAmplifier());
            entry.addProperty("duration", effect.getDuration());
            entry.addProperty("ambient", effect.isAmbient());
            effects.add(entry);
        }
        json.add("effects", effects);
        if (task != null) {
            JsonObject action = new JsonObject();
            action.addProperty("op", task.op);
            action.addProperty("ticksActive", ticks - task.startedTick);
            if (task.describe() != null) {
                action.addProperty("detail", task.describe());
            }
            json.add("action", action);
        } else {
            json.add("action", com.google.gson.JsonNull.INSTANCE);
        }
        JsonObject baritone = new JsonObject();
        baritone.addProperty("available", BaritoneCompat.available());
        if (BaritoneCompat.available()) {
            baritone.addProperty("pathing", BaritoneCompat.pathing());
        }
        json.add("baritone", baritone);
        return json;
    }

    private JsonObject scanResult(String requestId, JsonObject message) {
        int radius = intOr(message, "radius", 32);
        if (radius < 4 || radius > MAX_SCAN_RADIUS) {
            throw new IllegalArgumentException("radius must be 4-" + MAX_SCAN_RADIUS);
        }
        int limit = intOr(message, "limit", 30);
        if (limit < 1 || limit > MAX_SCAN_RESULTS) {
            throw new IllegalArgumentException("limit must be 1-" + MAX_SCAN_RESULTS);
        }
        boolean includePlayers = !message.has("includePlayers")
                || message.get("includePlayers").getAsBoolean();
        String typeFilter = string(message, "type");
        List<Entity> matches = new ArrayList<>();
        for (Entity entity : mc.level.entitiesForRendering()) {
            if (entity == mc.player) {
                if (!includePlayers) {
                    continue;
                }
                continue;
            }
            if (!(entity instanceof LivingEntity)) {
                continue;
            }
            if (mc.player.distanceTo(entity) > radius) {
                continue;
            }
            if (typeFilter != null && !matchesFilter(entity, typeFilter)) {
                continue;
            }
            matches.add(entity);
        }
        matches.sort((a, b) -> Double.compare(mc.player.distanceTo(a), mc.player.distanceTo(b)));
        JsonObject json = new JsonObject();
        json.addProperty("type", "survivalScanResult");
        if (requestId != null) {
            json.addProperty("requestId", requestId);
        }
        JsonArray found = new JsonArray();
        for (Entity entity : matches) {
            if (found.size() >= limit) {
                break;
            }
            LivingEntity living = (LivingEntity) entity;
            JsonObject entry = new JsonObject();
            entry.addProperty("uuid", entity.getUUID().toString());
            entry.addProperty("type", BuiltInRegistries.ENTITY_TYPE.getKey(entity.getType()).toString());
            entry.addProperty("name", entity.getName().getString());
            entry.addProperty("x", round(entity.getX()));
            entry.addProperty("y", round(entity.getY()));
            entry.addProperty("z", round(entity.getZ()));
            entry.addProperty("distance", round(mc.player.distanceTo(entity)));
            entry.addProperty("health", round(living.getHealth()));
            entry.addProperty("maxHealth", round(living.getMaxHealth()));
            entry.addProperty("hostile", living instanceof Enemy);
            found.add(entry);
        }
        json.addProperty("count", found.size());
        json.add("entities", found);
        return json;
    }

    // ---------------------------------------------------------------- instant ops

    private void look(WebSocket connection, String requestId, JsonObject message) {
        LocalPlayer player = mc.player;
        if (message.has("pos") && message.get("pos").isJsonArray()) {
            JsonArray pos = message.getAsJsonArray("pos");
            lookAt(player, pos.get(0).getAsDouble(), pos.get(1).getAsDouble(), pos.get(2).getAsDouble());
        } else if (message.has("entity") || message.has("type")) {
            Entity entity = resolveEntity(message);
            lookAt(player, entity.getX(), entity.getEyeY(), entity.getZ());
        } else if (message.has("yaw") || message.has("pitch")) {
            player.setYRot((float) doubleOr(message, "yaw", player.getYRot()));
            player.setXRot((float) Math.clamp(doubleOr(message, "pitch", player.getXRot()), -90, 90));
        } else {
            throw new IllegalArgumentException("look needs pos, entity/type, or yaw/pitch");
        }
        JsonObject result = actionResult(requestId, "look");
        result.addProperty("yaw", round(player.getYRot()));
        result.addProperty("pitch", round(player.getXRot()));
        ws.send(connection, result);
    }

    private void place(WebSocket connection, String requestId, JsonObject message) {
        BlockPos pos = blockPos(message);
        if (!mc.level.getBlockState(pos).isAir()) {
            JsonObject json = actionResult(requestId, "place");
            json.addProperty("position", pos.toString());
            json.addProperty("placed", false);
            json.addProperty("hint", "target position already contains a block");
            ws.send(connection, json);
            return;
        }
        Integer fromSlot = message.has("fromSlot") && message.get("fromSlot").isJsonPrimitive()
                ? message.get("fromSlot").getAsInt()
                : null;
        if (fromSlot != null) {
            if (fromSlot < 0 || fromSlot > 8) {
                throw new IllegalArgumentException("fromSlot must be a hotbar index 0-8");
            }
            mc.player.getInventory().setSelectedSlot(fromSlot);
            mc.player.connection.send(new ServerboundSetCarriedItemPacket(fromSlot));
        }
        Direction attachFace = parseDirection(string(message, "face"), pos, true);
        if (attachFace == null) {
            attachFace = autoAttachFace(pos);
        }
        BlockPos support = pos.relative(attachFace.getOpposite());
        boolean sneak = flag(message, "sneak", false);
        Vec3 hitVec = Vec3.atCenterOf(support).add(vec(attachFace).scale(0.49));
        BlockHitResult hit = new BlockHitResult(hitVec, attachFace, support, false);
        lookAt(mc.player, hitVec.x, hitVec.y, hitVec.z);
        InteractionResult interaction;
        if (sneak) {
            mc.options.keyShift.setDown(true);
        }
        try {
            interaction = mc.gameMode.useItemOn(mc.player, InteractionHand.MAIN_HAND, hit);
            mc.player.swing(InteractionHand.MAIN_HAND);
        } finally {
            if (sneak) {
                mc.options.keyShift.setDown(false);
            }
        }
        boolean placed = !mc.level.getBlockState(pos).isAir();
        JsonObject json = actionResult(requestId, "place");
        json.addProperty("position", pos.toString());
        json.addProperty("attachFace", attachFace.getName());
        json.addProperty("placed", placed);
        json.addProperty("interaction", resultString(interaction));
        json.add("held", InventoryAdapter.itemJson(mc.player.getInventory().getSelectedItem()));
        if (!placed) {
            json.addProperty("hint",
                    "The block was not placed. Check that the held item is a placeable block, the attach face is "
                            + "solid and the position is within reach (~4.5 blocks).");
        }
        ws.send(connection, json);
    }

    private void interactBlock(WebSocket connection, String requestId, JsonObject message) {
        BlockPos pos = blockPos(message);
        boolean sneak = flag(message, "sneak", false);
        Direction face = parseDirection(string(message, "face"), pos, false);
        if (face == null) {
            face = faceTowardPlayer(pos);
        }
        Vec3 hitVec = Vec3.atCenterOf(pos).add(vec(face).scale(0.49));
        BlockHitResult hit = new BlockHitResult(hitVec, face, pos, false);
        lookAt(mc.player, hitVec.x, hitVec.y, hitVec.z);
        InteractionResult interaction;
        if (sneak) {
            mc.options.keyShift.setDown(true);
        }
        try {
            interaction = mc.gameMode.useItemOn(mc.player, InteractionHand.MAIN_HAND, hit);
            mc.player.swing(InteractionHand.MAIN_HAND);
        } finally {
            if (sneak) {
                mc.options.keyShift.setDown(false);
            }
        }
        JsonObject json = actionResult(requestId, "interactBlock");
        json.addProperty("position", pos.toString());
        json.addProperty("face", face.getName());
        json.addProperty("interaction", resultString(interaction));
        ws.send(connection, json);
    }

    private void interactEntity(WebSocket connection, String requestId, JsonObject message) {
        Entity entity = resolveEntity(message);
        boolean sneak = flag(message, "sneak", false);
        lookAt(mc.player, entity.getX(), entity.getEyeY(), entity.getZ());
        InteractionResult interaction;
        if (sneak) {
            mc.options.keyShift.setDown(true);
        }
        try {
            interaction = mc.gameMode.interact(
                    mc.player, entity, new EntityHitResult(entity), InteractionHand.MAIN_HAND);
            mc.player.swing(InteractionHand.MAIN_HAND);
        } finally {
            if (sneak) {
                mc.options.keyShift.setDown(false);
            }
        }
        JsonObject json = actionResult(requestId, "interactEntity");
        json.addProperty("target", entity.getName().getString());
        json.addProperty("uuid", entity.getUUID().toString());
        json.addProperty("interaction", resultString(interaction));
        ws.send(connection, json);
    }

    // ---------------------------------------------------------------- task loop

    public void tick() {
        ticks++;
        if (task == null) {
            return;
        }
        if (mc.player == null || mc.level == null) {
            finishTask("left_world", false, null);
            return;
        }
        if (task.tick()) {
            clearTask();
        }
    }

    private void startTask(Task next) {
        if (task != null) {
            cancelTask("replaced");
        }
        task = next;
        task.startedTick = ticks;
        if (mc.isPaused() || (mc.getSingleplayerServer() != null && mc.getSingleplayerServer().isPaused())) {
            pauseGuard.acquire();
            task.pauseHeld = true;
        }
    }

    /** Sends the task's final result; returns the cancelled op name or null. */
    private String cancelTask(String status) {
        Task current = task;
        if (current == null) {
            return null;
        }
        current.interrupt();
        current.sendResult(status, false, null);
        clearTask();
        return current.op;
    }

    private void finishTask(String status, boolean ok, JsonObject data) {
        task.interrupt();
        task.sendResult(status, ok, data);
    }

    private void clearTask() {
        keys.release(mc);
        if (task != null && task.pauseHeld) {
            pauseGuard.release();
        }
        task = null;
    }

    public void onBridgeDisconnect() {
        mc.execute(this::abortAll);
    }

    public void onGameDisconnect() {
        abortAll();
    }

    private void abortAll() {
        if (task != null) {
            task.interrupt();
            clearTask();
        } else {
            keys.release(mc);
        }
        BaritoneCompat.stop();
    }

    /** Current task description for status payloads, or null when idle. */
    public String activeAction() {
        Task current = task;
        if (current == null) {
            return null;
        }
        return current.op + (current.describe() != null ? ": " + current.describe() : "");
    }

    private abstract class Task {
        final WebSocket connection;
        final String requestId;
        final String op;
        final long deadline;
        long startedTick;
        boolean pauseHeld;

        Task(WebSocket connection, String requestId, String op, long deadline) {
            this.connection = connection;
            this.requestId = requestId;
            this.op = op;
            this.deadline = deadline;
        }

        /** @return true when finished (the result has been sent). */
        abstract boolean tick();

        /** Releases task-held resources (keys, Baritone); the result is sent separately. */
        void interrupt() {
            keys.release(mc);
        }

        String describe() {
            return null;
        }

        void sendResult(String status, boolean ok, JsonObject data) {
            JsonObject json = actionResult(requestId, op);
            json.addProperty("status", status);
            json.addProperty("ok", ok);
            json.addProperty("ticksActive", ticks - startedTick);
            if (data != null) {
                for (var entry : data.entrySet()) {
                    json.add(entry.getKey(), entry.getValue());
                }
            }
            ws.send(connection, json);
        }

        boolean expired() {
            return ticks >= deadline;
        }
    }

    /** Native steering walk: face the target, walk forward, jump one-block steps. */
    private final class WalkTask extends Task {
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

        WalkTask(WebSocket connection, String requestId, JsonObject message) {
            super(connection, requestId, "walk",
                    ticks + bounded(message, "timeoutTicks", DEFAULT_WALK_TICKS, MAX_WALK_TICKS));
            JsonArray pos = requireArray(message, "target");
            if (pos.size() != 3) {
                throw new IllegalArgumentException("target must be [x, y, z]");
            }
            this.targetX = pos.get(0).getAsDouble();
            this.targetY = pos.get(1).getAsDouble();
            this.targetZ = pos.get(2).getAsDouble();
            this.arriveRadius = Math.clamp(doubleOr(message, "arriveRadius", 1.2), 0.5, 8);
            this.sprint = flag(message, "sprint", false);
            this.sneak = flag(message, "sneak", false);
            this.allowJump = flag(message, "jump", true);
            this.describe = "walk to " + (int) targetX + " " + (int) targetY + " " + (int) targetZ;
        }

        @Override
        String describe() {
            return describe;
        }

        @Override
        boolean tick() {
            LocalPlayer player = mc.player;
            double dx = targetX - player.getX();
            double dy = targetY - player.getY();
            double dz = targetZ - player.getZ();
            double horizontal = Math.sqrt(dx * dx + dz * dz);
            if (horizontal <= arriveRadius) {
                JsonObject data = new JsonObject();
                data.addProperty("distanceRemaining", round(horizontal));
                data.addProperty("yOffset", round(dy));
                sendResult("arrived", true, data);
                return true;
            }
            if (expired()) {
                JsonObject data = new JsonObject();
                data.addProperty("distanceRemaining", round(horizontal));
                sendResult("timeout", false, data);
                return true;
            }
            // Progress check every 10 ticks: without movement, arm jump assist, then fail.
            if (ticks - lastProgressTick >= 10) {
                lastProgressTick = ticks;
                if (lastPosition != null && player.position().distanceTo(lastPosition) < 0.25) {
                    stuckChecks++;
                } else {
                    stuckChecks = 0;
                }
                lastPosition = player.position();
                if (stuckChecks >= 3) {
                    jumpAssistUntil = ticks + 10;
                }
                if (stuckChecks >= 8) {
                    JsonObject data = new JsonObject();
                    data.addProperty("distanceRemaining", round(horizontal));
                    data.addProperty("hint",
                            "No progress for ~4s; the route is likely blocked by terrain, a wall or water. "
                                    + "Use dig_block, place_block, or the Baritone engine for obstacles.");
                    sendResult("stuck", false, data);
                    return true;
                }
            }
            faceYaw(player, Math.toDegrees(Math.atan2(-dx, dz)));
            player.setXRot((float) Math.clamp(-Math.toDegrees(Math.atan2(dy, horizontal)), -60, 60));
            boolean collided = player.horizontalCollision;
            boolean wantJump = allowJump
                    && (ticks < jumpAssistUntil
                            || (collided && player.onGround())
                            || (player.isInWater() && player.isUnderWater()));
            keys.apply(mc, true, false, false, false, wantJump, sneak,
                    sprint && horizontal > 3 && !collided && !sneak);
            return false;
        }
    }

    /** Baritone-driven walk for long or obstacle-heavy distances; arrival by distance. */
    private final class BaritoneTask extends Task {
        final int targetX;
        final int targetY;
        final int targetZ;
        final double arriveRadius;
        private boolean issued;

        BaritoneTask(WebSocket connection, String requestId, JsonObject message, long timeoutTicks) {
            super(connection, requestId, "walk", ticks + timeoutTicks);
            JsonArray pos = requireArray(message, "target");
            if (pos.size() != 3) {
                throw new IllegalArgumentException("target must be [x, y, z]");
            }
            this.targetX = pos.get(0).getAsInt();
            this.targetY = pos.get(1).getAsInt();
            this.targetZ = pos.get(2).getAsInt();
            this.arriveRadius = Math.clamp(doubleOr(message, "arriveRadius", 2.5), 0.5, 8);
        }

        @Override
        String describe() {
            return "baritone path to " + targetX + " " + targetY + " " + targetZ;
        }

        @Override
        boolean tick() {
            LocalPlayer player = mc.player;
            double dx = targetX - player.getX();
            double dz = targetZ - player.getZ();
            double horizontal = Math.sqrt(dx * dx + dz * dz);
            if (horizontal <= arriveRadius) {
                sendResult("arrived", true, null);
                return true;
            }
            if (expired()) {
                JsonObject data = new JsonObject();
                data.addProperty("distanceRemaining", round(horizontal));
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
        void interrupt() {
            BaritoneCompat.stop();
        }
    }

    /** Follows an entity, keeping within arriveRadius until the duration expires. */
    private final class FollowTask extends Task {
        final UUID targetId;
        final double arriveRadius;
        final boolean sprint;
        private Entity target;

        FollowTask(WebSocket connection, String requestId, JsonObject message) {
            super(connection, requestId, "follow",
                    ticks + bounded(message, "durationTicks", DEFAULT_FOLLOW_TICKS, MAX_FOLLOW_TICKS));
            Entity resolved = resolveEntity(message);
            if (resolved == mc.player) {
                throw new IllegalArgumentException("cannot follow yourself");
            }
            this.target = resolved;
            this.targetId = resolved.getUUID();
            this.arriveRadius = Math.clamp(doubleOr(message, "arriveRadius", 2.5), 1, 16);
            this.sprint = flag(message, "sprint", true);
        }

        @Override
        String describe() {
            return "following " + (target == null ? targetId : target.getName().getString());
        }

        @Override
        boolean tick() {
            if (target == null || !target.isAlive() || target.level() != mc.level) {
                target = mc.level.getEntity(targetId);
                if (target == null) {
                    sendResult("target_lost", false, null);
                    return true;
                }
            }
            LocalPlayer player = mc.player;
            double distance = player.distanceTo(target);
            if (expired()) {
                JsonObject data = new JsonObject();
                data.addProperty("distance", round(distance));
                sendResult("duration", true, data);
                return true;
            }
            if (distance > arriveRadius) {
                double dx = target.getX() - player.getX();
                double dz = target.getZ() - player.getZ();
                faceYaw(player, Math.toDegrees(Math.atan2(-dx, dz)));
                player.setXRot(0);
                keys.apply(mc, true, false, false, false,
                        player.horizontalCollision && player.onGround(),
                        false, sprint && distance > 5);
            } else {
                keys.apply(mc, false, false, false, false, false, false, false);
                lookAt(player, target.getX(), target.getEyeY(), target.getZ());
            }
            return false;
        }
    }

    /** Melee combat: approach on demand, attack when the cooldown bar is charged. */
    private final class AttackTask extends Task {
        final UUID targetId;
        final int maxSwings;
        final boolean sprint;
        final boolean crit;
        final boolean approach;
        private Entity target;
        private int swings;
        private long lastSwingTick = Long.MIN_VALUE;
        private boolean waitingForFall;

        AttackTask(WebSocket connection, String requestId, JsonObject message) {
            super(connection, requestId, "attack",
                    ticks + bounded(message, "timeoutTicks", DEFAULT_ATTACK_TICKS, MAX_ATTACK_TICKS));
            Entity resolved = resolveEntity(message);
            if (!(resolved instanceof LivingEntity)) {
                throw new IllegalArgumentException("attack target must be a living entity");
            }
            this.target = resolved;
            this.targetId = resolved.getUUID();
            this.maxSwings = bounded(message, "swings", 8, 64);
            this.sprint = flag(message, "sprint", false);
            this.crit = flag(message, "crit", true);
            this.approach = flag(message, "approach", true);
        }

        @Override
        String describe() {
            return "attacking " + target.getName().getString() + " (" + swings + "/" + maxSwings + " swings)";
        }

        @Override
        boolean tick() {
            if (target == null || !target.isAlive() || target.level() != mc.level) {
                target = mc.level.getEntity(targetId);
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
                data.addProperty("targetHealth", round(living.getHealth()));
                sendResult("done", true, data);
                return true;
            }
            if (expired()) {
                JsonObject data = new JsonObject();
                data.addProperty("swings", swings);
                data.addProperty("targetHealth", round(living.getHealth()));
                sendResult("timeout", false, data);
                return true;
            }
            LocalPlayer player = mc.player;
            double distance = player.distanceTo(living);
            if (approach && distance > ATTACK_REACH) {
                double dx = living.getX() - player.getX();
                double dz = living.getZ() - player.getZ();
                faceYaw(player, Math.toDegrees(Math.atan2(-dx, dz)));
                player.setXRot(0);
                keys.apply(mc, true, false, false, false,
                        player.horizontalCollision && player.onGround(), false, sprint);
                return false;
            }
            keys.apply(mc, false, false, false, false, false, false, false);
            lookAt(player, living.getX(), living.getEyeY(), living.getZ());
            if (player.getAttackStrengthScale(0.5f) < 0.9f || ticks - lastSwingTick < 10) {
                return false;
            }
            if (crit && !player.isInWater()) {
                if (!waitingForFall) {
                    if (player.onGround()) {
                        waitingForFall = true;
                        keys.apply(mc, false, false, false, false, true, false, false);
                        return false;
                    }
                } else if (player.onGround() || player.fallDistance <= 0) {
                    return false;
                }
            }
            mc.gameMode.attack(player, living);
            player.swing(InteractionHand.MAIN_HAND);
            swings++;
            lastSwingTick = ticks;
            waitingForFall = false;
            return false;
        }
    }

    /** Breaks one block with survival timing (hold-attack progress, not setblock). */
    private final class DigTask extends Task {
        final BlockPos pos;
        final Direction face;
        final String blockId;
        private final String describe;

        DigTask(WebSocket connection, String requestId, JsonObject message) {
            super(connection, requestId, "dig",
                    ticks + bounded(message, "timeoutTicks", DEFAULT_DIG_TICKS, MAX_DIG_TICKS));
            this.pos = blockPos(message);
            if (mc.level.getBlockState(pos).isAir()) {
                throw new IllegalArgumentException("target block is already air");
            }
            this.face = parseDirection(string(message, "face"), pos, false);
            this.blockId = mc.level.getBlockState(pos).getBlock().getName().getString();
            this.describe = "digging " + blockId + " at " + pos.toShortString();
        }

        @Override
        String describe() {
            return describe;
        }

        @Override
        boolean tick() {
            if (mc.level.getBlockState(pos).isAir()) {
                sendResult("done", true, doneData());
                return true;
            }
            if (expired()) {
                mc.gameMode.stopDestroyBlock();
                JsonObject data = doneData();
                data.addProperty("hint",
                        "Timed out; the block needs a better tool, or the position is out of reach.");
                sendResult("timeout", false, data);
                return true;
            }
            Vec3 center = Vec3.atCenterOf(pos);
            lookAt(mc.player, center.x, center.y, center.z);
            Direction clickedFace = face != null ? face : faceTowardPlayer(pos);
            if (mc.gameMode.isDestroying()) {
                mc.gameMode.continueDestroyBlock(pos, clickedFace);
            } else {
                mc.gameMode.startDestroyBlock(pos, clickedFace);
            }
            mc.player.swing(InteractionHand.MAIN_HAND);
            return false;
        }

        private JsonObject doneData() {
            JsonObject data = new JsonObject();
            data.addProperty("block", blockId);
            data.addProperty("position", pos.toString());
            return data;
        }

        @Override
        void interrupt() {
            mc.gameMode.stopDestroyBlock();
            keys.release(mc);
        }
    }

    /** Uses (holds right-click on) the held item: eating, drinking, shields, bows. */
    private final class UseItemTask extends Task {
        final int duration;
        final InteractionHand hand;

        private int elapsed;
        private InteractionResult startResult;

        UseItemTask(WebSocket connection, String requestId, JsonObject message) {
            super(connection, requestId, "useItem",
                    ticks + bounded(message, "ticks", DEFAULT_USE_TICKS, MAX_USE_TICKS));
            this.duration = bounded(message, "ticks", DEFAULT_USE_TICKS, MAX_USE_TICKS);
            this.hand = "offhand".equals(string(message, "hand"))
                    ? InteractionHand.OFF_HAND
                    : InteractionHand.MAIN_HAND;
        }

        @Override
        String describe() {
            return "using " + (mc.player == null ? "?" : heldName());
        }

        private String heldName() {
            ItemStack stack = hand == InteractionHand.OFF_HAND
                    ? mc.player.getOffhandItem()
                    : mc.player.getMainHandItem();
            return stack.isEmpty() ? "nothing" : stack.getHoverName().getString();
        }

        @Override
        boolean tick() {
            if (elapsed == 0) {
                startResult = mc.gameMode.useItem(mc.player, hand);
                if (startResult == InteractionResult.FAIL) {
                    JsonObject data = new JsonObject();
                    data.addProperty("item", heldName());
                    data.addProperty("hint",
                            "The item refused interaction (empty hand, wrong context, or already full).");
                    sendResult("failed", false, data);
                    return true;
                }
            }
            elapsed++;
            keys.holdUse(mc, true);
            boolean finishedUsing = elapsed > 2 && !mc.player.isUsingItem();
            if (elapsed >= duration || finishedUsing) {
                keys.holdUse(mc, false);
                if (mc.player.isUsingItem()) {
                    mc.player.releaseUsingItem();
                }
                JsonObject data = new JsonObject();
                data.addProperty("item", heldName());
                data.addProperty("usedTicks", elapsed);
                data.addProperty("interaction", resultString(startResult));
                sendResult("done", true, data);
                return true;
            }
            return false;
        }

        @Override
        void interrupt() {
            keys.holdUse(mc, false);
            if (mc.player != null && mc.player.isUsingItem()) {
                mc.player.releaseUsingItem();
            }
        }
    }

    // ---------------------------------------------------------------- helpers

    /** Synthetic key state; re-asserted every tick because focus loss clears it. */
    private static final class Keys {
        private boolean forward;
        private boolean back;
        private boolean left;
        private boolean right;
        private boolean jump;
        private boolean sneak;
        private boolean sprint;

        void apply(
                Minecraft mc,
                boolean forward,
                boolean back,
                boolean left,
                boolean right,
                boolean jump,
                boolean sneak,
                boolean sprint) {
            this.forward = forward;
            this.back = back;
            this.left = left;
            this.right = right;
            this.jump = jump;
            this.sneak = sneak;
            this.sprint = sprint;
            if (mc.options != null) {
                set(mc.options.keyUp, forward);
                set(mc.options.keyDown, back);
                set(mc.options.keyLeft, left);
                set(mc.options.keyRight, right);
                set(mc.options.keyJump, jump);
                set(mc.options.keyShift, sneak);
                set(mc.options.keySprint, sprint);
            }
            if (mc.player != null) {
                mc.player.setSprinting(sprint && forward);
            }
        }

        void holdUse(Minecraft mc, boolean down) {
            if (mc.options != null) {
                set(mc.options.keyUse, down);
            }
        }

        void release(Minecraft mc) {
            apply(mc, false, false, false, false, false, false, false);
            if (mc.options != null) {
                set(mc.options.keyUse, false);
            }
        }

        private static void set(KeyMapping key, boolean down) {
            if (key.isDown() != down) {
                key.setDown(down);
            }
        }
    }

    /** Turns toward a yaw at a bounded rate so the walk reads naturally for the player. */
    private static void faceYaw(LocalPlayer player, double targetYaw) {
        float current = player.getYRot();
        double delta = Mth.wrapDegrees((float) (targetYaw - current));
        float step = (float) Math.clamp(delta, -MAX_YAW_STEP, MAX_YAW_STEP);
        player.setYRot(current + step);
        player.setYHeadRot(player.getYRot());
    }

    private static void lookAt(LocalPlayer player, double x, double y, double z) {
        double dx = x - player.getX();
        double dy = y - player.getEyeY();
        double dz = z - player.getZ();
        double horizontal = Math.sqrt(dx * dx + dz * dz);
        player.setYRot(Mth.wrapDegrees((float) Math.toDegrees(Math.atan2(-dx, dz))));
        player.setXRot((float) Math.clamp(-Math.toDegrees(Math.atan2(dy, horizontal)), -90, 90));
        player.setYHeadRot(player.getYRot());
    }

    private static Vec3 vec(Direction direction) {
        return new Vec3(direction.getStepX(), direction.getStepY(), direction.getStepZ());
    }

    /** Face of the block that points back toward the player's eyes. */
    private Direction faceTowardPlayer(BlockPos pos) {
        Vec3 delta = mc.player.getEyePosition().subtract(Vec3.atCenterOf(pos));
        Direction best = Direction.UP;
        double bestDot = Double.NEGATIVE_INFINITY;
        for (Direction direction : Direction.values()) {
            double dot = vec(direction).dot(delta);
            if (dot > bestDot) {
                bestDot = dot;
                best = direction;
            }
        }
        return best;
    }

    /**
     * For placement: the direction from the new block toward the closest solid
     * neighbouring block, whose face the new block will attach to.
     */
    private Direction autoAttachFace(BlockPos pos) {
        Direction best = null;
        double bestDistance = Double.POSITIVE_INFINITY;
        for (Direction direction : Direction.values()) {
            BlockPos neighbor = pos.relative(direction);
            if (!mc.level.getBlockState(neighbor).blocksMotion()) {
                continue;
            }
            double distance = mc.player.getEyePosition().distanceTo(Vec3.atCenterOf(neighbor));
            if (distance < bestDistance) {
                bestDistance = distance;
                best = direction;
            }
        }
        if (best == null) {
            throw new IllegalArgumentException(
                    "no solid neighbour found for " + pos.toShortString() + "; pass an explicit face");
        }
        return best;
    }

    private boolean matchesFilter(Entity entity, String filter) {
        String typeId = BuiltInRegistries.ENTITY_TYPE.getKey(entity.getType()).toString();
        if (typeId.contains(filter)) {
            return true;
        }
        return entity.getName().getString().toLowerCase().contains(filter.toLowerCase());
    }

    /** Resolves the entity from a uuid ("entity") or the nearest match of a type/name filter. */
    private Entity resolveEntity(JsonObject message) {
        String uuid = string(message, "entity");
        if (uuid != null) {
            Entity entity = null;
            try {
                entity = mc.level.getEntity(UUID.fromString(uuid));
            } catch (IllegalArgumentException ignored) {
                entity = null;
            }
            if (entity == null) {
                throw new IllegalArgumentException("no entity with uuid " + uuid);
            }
            return entity;
        }
        String typeFilter = string(message, "type");
        if (typeFilter == null) {
            throw new IllegalArgumentException("provide 'entity' uuid or a 'type' filter");
        }
        Entity best = null;
        double bestDistance = Double.POSITIVE_INFINITY;
        for (Entity candidate : mc.level.entitiesForRendering()) {
            if (!(candidate instanceof LivingEntity) || candidate == mc.player) {
                continue;
            }
            if (!matchesFilter(candidate, typeFilter)) {
                continue;
            }
            double distance = mc.player.distanceTo(candidate);
            if (distance < bestDistance) {
                bestDistance = distance;
                best = candidate;
            }
        }
        if (best == null) {
            throw new IllegalArgumentException("no entity matching '" + typeFilter + "' nearby");
        }
        return best;
    }

    private Direction parseDirection(String name, BlockPos pos, boolean forPlacement) {
        if (name == null || name.isBlank() || "auto".equals(name)) {
            return null;
        }
        Direction direction = Direction.byName(name);
        if (direction == null) {
            throw new IllegalArgumentException("unknown face '" + name + "' (north/east/south/west/up/down)");
        }
        if (forPlacement && !mc.level.getBlockState(pos.relative(direction.getOpposite())).blocksMotion()) {
            throw new IllegalArgumentException(
                    "face '" + name + "' has no solid support block at "
                            + pos.relative(direction.getOpposite()).toShortString());
        }
        return direction;
    }

    private BlockPos blockPos(JsonObject message) {
        JsonArray pos = requireArray(message, "pos");
        if (pos.size() != 3) {
            throw new IllegalArgumentException("'pos' must have exactly 3 entries");
        }
        try {
            return new BlockPos(pos.get(0).getAsInt(), pos.get(1).getAsInt(), pos.get(2).getAsInt());
        } catch (RuntimeException e) {
            throw new IllegalArgumentException("'pos' must be block integers [x, y, z]");
        }
    }

    private static JsonArray requireArray(JsonObject message, String key) {
        if (!message.has(key) || !message.get(key).isJsonArray()) {
            throw new IllegalArgumentException("missing '" + key + "' array");
        }
        return message.getAsJsonArray(key);
    }

    private JsonObject actionResult(String requestId, String op) {
        JsonObject json = new JsonObject();
        json.addProperty("type", "survivalActionResult");
        if (requestId != null) {
            json.addProperty("requestId", requestId);
        }
        json.addProperty("op", op);
        json.addProperty("status", "ok");
        json.addProperty("ok", true);
        return json;
    }

    private static String resultString(InteractionResult result) {
        if (result == null) {
            return "none";
        }
        if (result == InteractionResult.SUCCESS) {
            return "success";
        }
        if (result == InteractionResult.SUCCESS_SERVER) {
            return "success";
        }
        if (result == InteractionResult.CONSUME) {
            return "consume";
        }
        if (result == InteractionResult.FAIL) {
            return "fail";
        }
        if (result == InteractionResult.TRY_WITH_EMPTY_HAND) {
            return "try_empty_hand";
        }
        return "pass";
    }

    private static String string(JsonObject message, String key) {
        return message.has(key) && !message.get(key).isJsonNull()
                ? message.get(key).getAsString()
                : null;
    }

    private static boolean flag(JsonObject message, String key, boolean fallback) {
        return message.has(key) && !message.get(key).isJsonNull()
                ? message.get(key).getAsBoolean()
                : fallback;
    }

    private static int intOr(JsonObject message, String key, int fallback) {
        try {
            return message.has(key) && message.get(key).isJsonPrimitive()
                    ? message.get(key).getAsInt()
                    : fallback;
        } catch (RuntimeException e) {
            throw new IllegalArgumentException("'" + key + "' must be an integer");
        }
    }

    private static double doubleOr(JsonObject message, String key, double fallback) {
        try {
            return message.has(key) && message.get(key).isJsonPrimitive()
                    ? message.get(key).getAsDouble()
                    : fallback;
        } catch (RuntimeException e) {
            throw new IllegalArgumentException("'" + key + "' must be a number");
        }
    }

    private static int bounded(JsonObject message, String key, int fallback, int max) {
        return Math.clamp(intOr(message, key, fallback), 1, max);
    }

    private static double round(double value) {
        return Math.round(value * 100.0) / 100.0;
    }
}
