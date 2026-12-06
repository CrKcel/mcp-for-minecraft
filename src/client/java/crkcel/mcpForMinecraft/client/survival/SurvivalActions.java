package crkcel.mcpForMinecraft.client.survival;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.net.McpWebSocketServer;
import crkcel.mcpForMinecraft.client.util.Format;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.network.protocol.game.ServerboundSetCarriedItemPacket;
import net.minecraft.util.Mth;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.InteractionResult;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.phys.BlockHitResult;
import net.minecraft.world.phys.Vec3;
import org.java_websocket.WebSocket;

import java.util.UUID;

/**
 * Instant (non-queued) survival operations: look, place, block/entity
 * interaction — plus the aiming, entity-resolution and result-envelope helpers
 * shared with the sustained tasks.
 */
public final class SurvivalActions {
    private static final float MAX_YAW_STEP = 50.0f;

    private final Minecraft mc;
    private final McpWebSocketServer ws;

    public SurvivalActions(Minecraft mc, McpWebSocketServer ws) {
        this.mc = mc;
        this.ws = ws;
    }

    // ------------------------------------------------------------ instant ops

    public void look(WebSocket connection, String requestId, JsonObject message) {
        LocalPlayer player = mc.player;
        if (player == null) {
            throw new SurvivalError("no_world", "no world is loaded");
        }
        if (message.has("pos") && message.get("pos").isJsonArray()) {
            JsonArray pos = message.getAsJsonArray("pos");
            lookAt(player, pos.get(0).getAsDouble(), pos.get(1).getAsDouble(), pos.get(2).getAsDouble());
        } else if (message.has("entity") || message.has("type")) {
            Entity entity = resolveEntity(mc, message);
            lookAt(player, entity.getX(), entity.getEyeY(), entity.getZ());
        } else if (message.has("yaw") || message.has("pitch")) {
            player.setYRot((float) JsonArgs.doubleOr(message, "yaw", player.getYRot()));
            player.setXRot((float) Math.clamp(JsonArgs.doubleOr(message, "pitch", player.getXRot()), -90, 90));
        } else {
            throw new IllegalArgumentException("look needs pos, entity/type, or yaw/pitch");
        }
        JsonObject result = actionResult(requestId, "look");
        result.addProperty("yaw", Format.round(player.getYRot(), 2));
        result.addProperty("pitch", Format.round(player.getXRot(), 2));
        ws.send(connection, result);
    }

    public void place(WebSocket connection, String requestId, JsonObject message) {
        LocalPlayer player = mc.player;
        var level = mc.level;
        var gameMode = mc.gameMode;
        if (player == null || level == null || gameMode == null) {
            throw new SurvivalError("no_world", "no world is loaded");
        }
        BlockPos pos = blockPos(message);
        if (!level.getBlockState(pos).isAir()) {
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
            selectHotbarSlot(mc, fromSlot);
        }
        Direction attachFace = parseDirection(mc, JsonArgs.string(message, "face"), pos, true);
        if (attachFace == null) {
            attachFace = autoAttachFace(mc, pos);
        }
        BlockPos support = pos.relative(attachFace.getOpposite());
        boolean sneak = JsonArgs.flag(message, "sneak", false);
        Vec3 hitVec = Vec3.atCenterOf(support).add(vec(attachFace).scale(0.49));
        BlockHitResult hit = new BlockHitResult(hitVec, attachFace, support, false);
        lookAt(player, hitVec.x, hitVec.y, hitVec.z);
        InteractionResult interaction;
        if (sneak) {
            mc.options.keyShift.setDown(true);
        }
        try {
            interaction = gameMode.useItemOn(player, InteractionHand.MAIN_HAND, hit);
            player.swing(InteractionHand.MAIN_HAND);
        } finally {
            if (sneak) {
                mc.options.keyShift.setDown(false);
            }
        }
        boolean placed = !level.getBlockState(pos).isAir();
        JsonObject json = actionResult(requestId, "place");
        json.addProperty("position", pos.toString());
        json.addProperty("attachFace", attachFace.getName());
        json.addProperty("placed", placed);
        json.addProperty("interaction", resultString(interaction));
        json.add("held", InventoryAdapter.itemJson(player.getInventory().getSelectedItem()));
        if (!placed) {
            json.addProperty("hint",
                    "The block was not placed. Check that the held item is a placeable block, the attach face is "
                            + "solid and the position is within reach (~4.5 blocks).");
        }
        ws.send(connection, json);
    }

    public void interactBlock(WebSocket connection, String requestId, JsonObject message) {
        LocalPlayer player = mc.player;
        var gameMode = mc.gameMode;
        if (player == null || gameMode == null) {
            throw new SurvivalError("no_world", "no world is loaded");
        }
        BlockPos pos = blockPos(message);
        boolean sneak = JsonArgs.flag(message, "sneak", false);
        Direction face = parseDirection(mc, JsonArgs.string(message, "face"), pos, false);
        if (face == null) {
            face = faceTowardPlayer(mc, pos);
        }
        Vec3 hitVec = Vec3.atCenterOf(pos).add(vec(face).scale(0.49));
        BlockHitResult hit = new BlockHitResult(hitVec, face, pos, false);
        lookAt(player, hitVec.x, hitVec.y, hitVec.z);
        InteractionResult interaction;
        if (sneak) {
            mc.options.keyShift.setDown(true);
        }
        try {
            interaction = gameMode.useItemOn(player, InteractionHand.MAIN_HAND, hit);
            player.swing(InteractionHand.MAIN_HAND);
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

    // ------------------------------------------------------------ shared helpers

    /** Selects a hotbar slot on the client and tells the server about it. */
    public static void selectHotbarSlot(Minecraft mc, int slot) {
        LocalPlayer player = mc.player;
        if (player == null) {
            return;
        }
        player.getInventory().setSelectedSlot(slot);
        player.connection.send(new ServerboundSetCarriedItemPacket(slot));
    }

    /** Builds the standard survival action result envelope. */
    public static JsonObject actionResult(String requestId, String op) {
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

    public static String resultString(InteractionResult result) {
        if (result == null) {
            return "none";
        }
        if (result == InteractionResult.SUCCESS || result == InteractionResult.SUCCESS_SERVER) {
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

    /** Turns toward a yaw at a bounded rate so the walk reads naturally for the player. */
    public static void faceYaw(LocalPlayer player, double targetYaw) {
        float current = player.getYRot();
        double delta = Mth.wrapDegrees((float) (targetYaw - current));
        float step = (float) Math.clamp(delta, -MAX_YAW_STEP, MAX_YAW_STEP);
        player.setYRot(current + step);
        player.setYHeadRot(player.getYRot());
    }

    public static void lookAt(LocalPlayer player, double x, double y, double z) {
        double dx = x - player.getX();
        double dy = y - player.getEyeY();
        double dz = z - player.getZ();
        double horizontal = Math.sqrt(dx * dx + dz * dz);
        player.setYRot(Mth.wrapDegrees((float) Math.toDegrees(Math.atan2(-dx, dz))));
        player.setXRot((float) Math.clamp(-Math.toDegrees(Math.atan2(dy, horizontal)), -90, 90));
        player.setYHeadRot(player.getYRot());
    }

    public static Vec3 vec(Direction direction) {
        return new Vec3(direction.getStepX(), direction.getStepY(), direction.getStepZ());
    }

    /** Face of the block that points back toward the player's eyes. */
    public static Direction faceTowardPlayer(Minecraft mc, BlockPos pos) {
        LocalPlayer player = mc.player;
        if (player == null) {
            throw new SurvivalError("no_world", "no world is loaded");
        }
        Vec3 delta = player.getEyePosition().subtract(Vec3.atCenterOf(pos));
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
    public static Direction autoAttachFace(Minecraft mc, BlockPos pos) {
        var level = mc.level;
        LocalPlayer player = mc.player;
        if (level == null || player == null) {
            throw new SurvivalError("no_world", "no world is loaded");
        }
        Direction best = null;
        double bestDistance = Double.POSITIVE_INFINITY;
        for (Direction direction : Direction.values()) {
            BlockPos neighbor = pos.relative(direction);
            if (!Block.canSupportRigidBlock(level, neighbor)) {
                continue;
            }
            double distance = player.getEyePosition().distanceTo(Vec3.atCenterOf(neighbor));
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

    public static boolean matchesFilter(Entity entity, String filter) {
        String typeId = BuiltInRegistries.ENTITY_TYPE.getKey(entity.getType()).toString();
        if (typeId.contains(filter)) {
            return true;
        }
        return entity.getName().getString().toLowerCase().contains(filter.toLowerCase());
    }

    /** Resolves the entity from a uuid ("entity") or the nearest match of a type/name filter. */
    public static Entity resolveEntity(Minecraft mc, JsonObject message) {
        var level = mc.level;
        LocalPlayer player = mc.player;
        if (level == null || player == null) {
            throw new SurvivalError("no_world", "no world is loaded");
        }
        String uuid = JsonArgs.string(message, "entity");
        if (uuid != null) {
            Entity entity;
            try {
                entity = level.getEntity(UUID.fromString(uuid));
            } catch (IllegalArgumentException ignored) {
                entity = null;
            }
            if (entity == null) {
                throw new IllegalArgumentException("no entity with uuid " + uuid);
            }
            return entity;
        }
        String typeFilter = JsonArgs.string(message, "type");
        if (typeFilter == null) {
            throw new IllegalArgumentException("provide 'entity' uuid or a 'type' filter");
        }
        Entity best = null;
        double bestDistance = Double.POSITIVE_INFINITY;
        for (Entity candidate : level.entitiesForRendering()) {
            if (!(candidate instanceof LivingEntity) || candidate == player) {
                continue;
            }
            if (matchesFilter(candidate, typeFilter)) {
                double distance = player.distanceTo(candidate);
                if (distance < bestDistance) {
                    bestDistance = distance;
                    best = candidate;
                }
            }
        }
        if (best == null) {
            throw new IllegalArgumentException("no entity matching '" + typeFilter + "' nearby");
        }
        return best;
    }

    public static Direction parseDirection(Minecraft mc, String name, BlockPos pos, boolean forPlacement) {
        if (name == null || name.isBlank() || "auto".equals(name)) {
            return null;
        }
        Direction direction = Direction.byName(name);
        if (direction == null) {
            throw new IllegalArgumentException("unknown face '" + name + "' (north/east/south/west/up/down)");
        }
        var level = mc.level;
        if (level == null) {
            throw new SurvivalError("no_world", "no world is loaded");
        }
        if (forPlacement && !Block.canSupportRigidBlock(level, pos.relative(direction.getOpposite()))) {
            throw new IllegalArgumentException(
                    "face '" + name + "' has no solid support block at "
                            + pos.relative(direction.getOpposite()).toShortString());
        }
        return direction;
    }

    public static BlockPos blockPos(JsonObject message) {
        JsonArray pos = JsonArgs.requireArray(message, "pos");
        if (pos.size() != 3) {
            throw new IllegalArgumentException("'pos' must have exactly 3 entries");
        }
        try {
            return new BlockPos(pos.get(0).getAsInt(), pos.get(1).getAsInt(), pos.get(2).getAsInt());
        } catch (RuntimeException e) {
            throw new IllegalArgumentException("'pos' must be block integers [x, y, z]");
        }
    }
}
