package crkcel.mcpForMinecraft.client.net;

import com.google.gson.JsonArray;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.jobs.JobExecutor;
import crkcel.mcpForMinecraft.client.jobs.RecentJobs;
import crkcel.mcpForMinecraft.client.jobs.UndoRecord;
import crkcel.mcpForMinecraft.client.jobs.placement.StrategyDetector;
import crkcel.mcpForMinecraft.client.litematic.LitematicaCompat;
import crkcel.mcpForMinecraft.client.survival.BaritoneCompat;
import crkcel.mcpForMinecraft.client.util.Blocks;
import crkcel.mcpForMinecraft.client.util.Format;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.LightLayer;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.phys.BlockHitResult;
import net.minecraft.world.phys.EntityHitResult;
import net.minecraft.world.phys.HitResult;
import org.java_websocket.WebSocket;

/**
 * Read-model responders for bridge status queries: the playerState payload and
 * the job history listing. Reads only — no job orchestration here.
 */
public final class StatusResponder {
    private final Minecraft mc;
    private final McpWebSocketServer server;
    private final JobExecutor executor;

    public StatusResponder(Minecraft mc, McpWebSocketServer server, JobExecutor executor) {
        this.mc = mc;
        this.server = server;
        this.executor = executor;
    }

    public void playerState(WebSocket connection, String requestId) {
        mc.execute(() -> {
            JsonObject result = buildPlayerState(requestId);
            server.send(connection, result);
        });
    }

    public JsonObject buildPlayerState(String requestId) {
        JsonObject result = new JsonObject();
        result.addProperty("type", "playerStateResult");
        if (requestId != null) {
            result.addProperty("requestId", requestId);
        }
        LocalPlayer player = mc.player;
        result.addProperty("inWorld", player != null && mc.level != null);
        if (player != null && mc.level != null) {
            result.addProperty("x", player.getX());
            result.addProperty("y", player.getY());
            result.addProperty("z", player.getZ());
            result.addProperty("eyeY", player.getEyeY());
            result.addProperty("yaw", player.getYRot());
            result.addProperty("pitch", player.getXRot());
            result.addProperty("dimension", mc.level.dimension().identifier().toString());
            result.addProperty("gameMode", mc.gameMode != null ? mc.gameMode.getPlayerMode().getName() : "unknown");
            result.addProperty("creative", player.isCreative());
            result.addProperty("spectator", player.isSpectator());
            result.addProperty("opLevel", StrategyDetector.opLevel(player));
            result.addProperty("reach", player.blockInteractionRange());
            result.addProperty("singleplayer", mc.hasSingleplayerServer());
            String strategy = StrategyDetector.describe(mc);
            result.addProperty("strategy", strategy);
            JsonObject supports = new JsonObject();
            supports.addProperty("dataOps", true);
            supports.addProperty("entityOps", "direct".equals(strategy));
            supports.addProperty("multiView", true);
            supports.addProperty("terrainQuery", true);
            supports.addProperty("spaceQuery", true);
            supports.addProperty("litematicExport", true);
            supports.addProperty("survival", true);
            supports.addProperty("events", true);
            supports.addProperty("chat", true);
            supports.addProperty("baritone", BaritoneCompat.available());
            result.add("supports", supports);
            result.addProperty("minY", mc.level.getMinY());
            result.addProperty("maxY", mc.level.getMaxY());
            int windowWidth = mc.getWindow().getWidth();
            int windowHeight = mc.getWindow().getHeight();
            result.addProperty("fov", mc.options.fov().get());
            result.addProperty("windowWidth", windowWidth);
            result.addProperty("windowHeight", windowHeight);
            result.addProperty("aspect", windowHeight <= 0 ? 16.0 / 9.0 : (double) windowWidth / windowHeight);
            int renderDistance = mc.options.renderDistance().get();
            if (mc.getSingleplayerServer() != null) {
                int serverViewDistance = mc.getSingleplayerServer().getPlayerList().getViewDistance();
                if (serverViewDistance > 0) {
                    renderDistance = Math.min(renderDistance, serverViewDistance);
                }
            }
            result.addProperty("renderDistance", renderDistance);
            appendLocalContext(result, mc.level, player);
        }
        result.addProperty("litematica", LitematicaCompat.isLoaded());
        result.addProperty("jobActive", executor.isBusy());
        result.addProperty("jobId", executor.currentJobId());
        result.addProperty("jobDone", executor.currentDone());
        result.addProperty("jobTotal", executor.currentTotal());
        result.addProperty("queuedJobs", executor.queued());
        result.addProperty("undoAvailable", executor.hasUndo());
        result.addProperty("undoDepth", executor.undoDepth());
        UndoRecord next = executor.undoNext();
        if (next == null) {
            result.add("undoNext", JsonNull.INSTANCE);
        } else {
            JsonObject undoNext = new JsonObject();
            undoNext.addProperty("jobId", next.jobId());
            undoNext.addProperty("dimension", next.dimension());
            undoNext.addProperty("entries", next.entries().size());
            if (next.bounds() != null) {
                undoNext.add("bbox", next.bounds().toJson());
            }
            result.add("undoNext", undoNext);
        }
        return result;
    }

    public void jobHistory(WebSocket connection, JsonObject message) {
        String requestId = Responses.requestId(message);
        int limit = 20;
        if (message.has("limit")) {
            try {
                limit = Math.clamp(message.get("limit").getAsInt(), 1, 100);
            } catch (RuntimeException ignored) {
                // keep default
            }
        }
        int finalLimit = limit;
        mc.execute(() -> {
            JsonObject result = new JsonObject();
            result.addProperty("type", "jobHistoryResult");
            if (requestId != null) {
                result.addProperty("requestId", requestId);
            }
            JsonArray entries = new JsonArray();
            for (RecentJobs.Entry entry : executor.recentJobs().recent(finalLimit)) {
                entries.add(entry.toJson());
            }
            result.add("entries", entries);
            server.send(connection, result);
        });
    }

    private void appendLocalContext(JsonObject result, Level level, LocalPlayer player) {
        BlockPos feet = player.blockPosition();
        int minY = level.getMinY();
        int maxY = level.getMaxY();

        // Block directly under player's feet
        if (feet.getY() - 1 >= minY) {
            result.addProperty("standingOn", Blocks.stringify(level.getBlockState(feet.below())));
        } else {
            result.add("standingOn", JsonNull.INSTANCE);
        }

        // Vertical clearance above player's head (up to 16 blocks)
        int headroom = 0;
        BlockPos.MutableBlockPos cursor = new BlockPos.MutableBlockPos();
        for (int dy = 2; dy < 18; dy++) {
            int y = feet.getY() + dy;
            if (y > maxY) {
                headroom++;
                continue;
            }
            cursor.set(feet.getX(), y, feet.getZ());
            BlockState state = level.getBlockState(cursor);
            if (!state.isAir() && !state.getCollisionShape(level, cursor).isEmpty()) {
                break;
            }
            headroom++;
        }
        result.addProperty("headroom", headroom);
        result.addProperty("canSeeSky", level.canSeeSky(feet));

        JsonObject light = new JsonObject();
        light.addProperty("sky", level.getBrightness(LightLayer.SKY, feet));
        light.addProperty("block", level.getBrightness(LightLayer.BLOCK, feet));
        result.add("light", light);

        // Crosshair target (block or entity)
        HitResult hit = mc.hitResult;
        if (hit instanceof BlockHitResult blockHit && hit.getType() == HitResult.Type.BLOCK) {
            BlockPos pos = blockHit.getBlockPos();
            JsonObject lookingAt = new JsonObject();
            lookingAt.addProperty("kind", "block");
            JsonArray posArr = new JsonArray();
            posArr.add(pos.getX());
            posArr.add(pos.getY());
            posArr.add(pos.getZ());
            lookingAt.add("pos", posArr);
            lookingAt.addProperty("face", blockHit.getDirection().getName());
            lookingAt.addProperty("block", Blocks.stringify(level.getBlockState(pos)));
            lookingAt.addProperty("dist", Format.round(player.getEyePosition().distanceTo(blockHit.getLocation()), 2));
            result.add("lookingAt", lookingAt);
        } else if (hit instanceof EntityHitResult entityHit && hit.getType() == HitResult.Type.ENTITY) {
            Entity target = entityHit.getEntity();
            JsonObject lookingAt = new JsonObject();
            lookingAt.addProperty("kind", "entity");
            lookingAt.addProperty("type", BuiltInRegistries.ENTITY_TYPE.getKey(target.getType()).toString());
            lookingAt.addProperty("uuid", target.getUUID().toString());
            lookingAt.addProperty("name", target.getName().getString());
            JsonArray posArr = new JsonArray();
            posArr.add(Format.round(target.getX(), 2));
            posArr.add(Format.round(target.getY(), 2));
            posArr.add(Format.round(target.getZ(), 2));
            lookingAt.add("pos", posArr);
            lookingAt.addProperty("dist", Format.round(player.getEyePosition().distanceTo(entityHit.getLocation()), 2));
            result.add("lookingAt", lookingAt);
        } else {
            result.add("lookingAt", JsonNull.INSTANCE);
        }
    }
}
