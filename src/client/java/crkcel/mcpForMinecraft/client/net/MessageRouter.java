package crkcel.mcpForMinecraft.client.net;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.camera.FreecamController;
import crkcel.mcpForMinecraft.client.camera.ScreenshotService;
import crkcel.mcpForMinecraft.client.jobs.BuildJob;
import crkcel.mcpForMinecraft.client.jobs.JobExecutor;
import crkcel.mcpForMinecraft.client.jobs.ResolvedOp;
import crkcel.mcpForMinecraft.client.jobs.placement.StrategyDetector;
import crkcel.mcpForMinecraft.client.palette.PaletteService;
import crkcel.mcpForMinecraft.client.util.Blocks;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.world.level.block.state.BlockState;
import org.java_websocket.WebSocket;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;

public final class MessageRouter {
    private static final Logger LOGGER = LoggerFactory.getLogger("mcp-for-minecraft/router");
    private static final int MAX_INVALID_REPORTED = 5;

    private final Minecraft mc;
    private final McpWebSocketServer server;
    private final PaletteService palette;
    private final ScreenshotService screenshots;
    private final JobExecutor executor;
    private final Map<String, PendingJob> pendingJobs = new ConcurrentHashMap<>();

    public MessageRouter(Minecraft mc, McpWebSocketServer server, PaletteService palette, ScreenshotService screenshots) {
        this.mc = mc;
        this.server = server;
        this.palette = palette;
        this.screenshots = screenshots;
        this.executor = new JobExecutor(mc, new JobListener());
    }

    public void tick() {
        executor.tick();
        screenshots.tick();
    }

    public void onDisconnect() {
        mc.execute(() -> {
            executor.cancel(null);
            FreecamController.setActive(false);
        });
    }

    public void handle(WebSocket connection, JsonObject message) {
        String type = message.get("type").getAsString();
        switch (type) {
            case "playerState" -> playerState(connection, requestId(message));
            case "status" -> playerState(connection, requestId(message));
            case "buildJob" -> onBuildChunk(connection, message);
            case "cancelJob" -> {
                String jobId = message.has("jobId") ? message.get("jobId").getAsString() : null;
                mc.execute(() -> {
                    boolean ok = executor.cancel(jobId);
                    JsonObject result = new JsonObject();
                    result.addProperty("type", "cancelResult");
                    result.addProperty("ok", ok);
                    server.send(connection, result);
                });
            }
            case "undo" -> mc.execute(() -> {
                boolean ok = executor.undo();
                if (!ok) {
                    server.send(connection, McpWebSocketServer.error(requestId(message),
                            executor.isBusy() ? "a job is still running" : "nothing to undo"));
                }
            });
            case "paletteQuery" -> paletteQuery(connection, message);
            case "screenshot" -> screenshots.request(connection, requestId(message), message);
            case "ping" -> {
                JsonObject pong = new JsonObject();
                pong.addProperty("type", "pong");
                server.send(connection, pong);
            }
            default -> server.send(connection, McpWebSocketServer.error(requestId(message), "unknown message type: " + type));
        }
    }

    private static String requestId(JsonObject message) {
        return message.has("requestId") ? message.get("requestId").getAsString() : null;
    }

    private void playerState(WebSocket connection, String requestId) {
        mc.execute(() -> {
            JsonObject result = buildPlayerState(requestId);
            server.send(connection, result);
        });
    }

    private JsonObject buildPlayerState(String requestId) {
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
            result.addProperty("creative", player.isCreative());
            result.addProperty("spectator", player.isSpectator());
            result.addProperty("opLevel", StrategyDetector.opLevel(player));
            result.addProperty("reach", player.blockInteractionRange());
            result.addProperty("singleplayer", mc.hasSingleplayerServer());
            result.addProperty("strategy", StrategyDetector.describe(mc));
        }
        result.addProperty("jobActive", executor.isBusy());
        result.addProperty("jobId", executor.currentJobId());
        result.addProperty("jobDone", executor.currentDone());
        result.addProperty("jobTotal", executor.currentTotal());
        result.addProperty("queuedJobs", executor.queued());
        result.addProperty("undoAvailable", executor.hasUndo());
        return result;
    }

    private void onBuildChunk(WebSocket connection, JsonObject message) {
        String jobId = message.has("jobId") ? message.get("jobId").getAsString() : null;
        if (jobId == null || jobId.isBlank()) {
            server.send(connection, McpWebSocketServer.error(requestId(message), "missing jobId"));
            return;
        }
        PendingJob pending = pendingJobs.computeIfAbsent(jobId, id -> new PendingJob());
        if (message.has("ops")) {
            JsonArray ops = message.getAsJsonArray("ops");
            for (int i = 0; i < ops.size(); i++) {
                pending.ops.add(ops.get(i).getAsJsonObject());
            }
        }
        boolean last = message.has("last") && message.get("last").getAsBoolean();
        if (!last) {
            return;
        }
        pendingJobs.remove(jobId);
        String commandRequestId = requestId(message);
        if (pending.ops.isEmpty()) {
            server.send(connection, McpWebSocketServer.error(commandRequestId, "empty job"));
            return;
        }
        List<JsonObject> rawOps = List.copyOf(pending.ops);
        mc.execute(() -> {
            List<ResolvedOp> ops = new ArrayList<>(rawOps.size());
            List<String> invalidSamples = new ArrayList<>();
            int invalid = 0;
            for (JsonObject raw : rawOps) {
                try {
                    int x = raw.get("x").getAsInt();
                    int y = raw.get("y").getAsInt();
                    int z = raw.get("z").getAsInt();
                    String spec = raw.get("block").getAsString();
                    BlockState state = Blocks.parse(spec);
                    if (state == null) {
                        invalid++;
                        if (invalidSamples.size() < MAX_INVALID_REPORTED) {
                            invalidSamples.add(spec);
                        }
                        continue;
                    }
                    ops.add(new ResolvedOp(new BlockPos(x, y, z), state));
                } catch (RuntimeException e) {
                    invalid++;
                    if (invalidSamples.size() < MAX_INVALID_REPORTED) {
                        invalidSamples.add(raw.toString());
                    }
                }
            }
            if (ops.isEmpty()) {
                server.send(connection, McpWebSocketServer.error(commandRequestId, "no valid blocks in job"));
                return;
            }
            JsonObject queued = new JsonObject();
            queued.addProperty("type", "jobQueued");
            queued.addProperty("jobId", jobId);
            queued.addProperty("total", ops.size());
            queued.addProperty("invalid", invalid);
            JsonArray samples = new JsonArray();
            invalidSamples.forEach(samples::add);
            queued.add("invalidSamples", samples);
            server.send(connection, queued);
            executor.submit(new BuildJob(jobId, ops, false));
        });
    }

    private void paletteQuery(WebSocket connection, JsonObject message) {
        String requestId = requestId(message);
        try {
            JsonObject paletteData = palette.get(60, TimeUnit.SECONDS);
            JsonObject result = new JsonObject();
            result.addProperty("type", "paletteResult");
            if (requestId != null) {
                result.addProperty("requestId", requestId);
            }
            result.add("palette", paletteData);
            server.send(connection, result);
        } catch (Exception e) {
            LOGGER.warn("palette query failed", e);
            JsonObject error = new JsonObject();
            error.addProperty("type", "paletteError");
            if (requestId != null) {
                error.addProperty("requestId", requestId);
            }
            error.addProperty("message", e.getMessage());
            server.send(connection, error);
        }
    }

    private final class JobListener implements JobExecutor.Listener {
        @Override
        public void accepted(BuildJob job, String strategy, int invalidOps) {
            JsonObject accepted = new JsonObject();
            accepted.addProperty("type", "jobAccepted");
            accepted.addProperty("jobId", job.id);
            accepted.addProperty("strategy", strategy);
            accepted.addProperty("total", job.ops.size());
            accepted.addProperty("undo", job.undo);
            server.broadcast(accepted);
        }

        @Override
        public void progress(String jobId, int done, int total) {
            JsonObject progress = new JsonObject();
            progress.addProperty("type", "progress");
            progress.addProperty("jobId", jobId);
            progress.addProperty("done", done);
            progress.addProperty("total", total);
            server.broadcast(progress);
        }

        @Override
        public void completed(String jobId, int placed, int skipped, long millis, boolean undoAvailable, String note) {
            JsonObject done = new JsonObject();
            done.addProperty("type", "jobDone");
            done.addProperty("jobId", jobId);
            done.addProperty("placed", placed);
            done.addProperty("skipped", skipped);
            done.addProperty("millis", millis);
            done.addProperty("undoAvailable", undoAvailable);
            if (note != null) {
                done.addProperty("note", note);
            }
            server.broadcast(done);
        }

        @Override
        public void failed(String jobId, String message) {
            JsonObject error = new JsonObject();
            error.addProperty("type", "jobError");
            error.addProperty("jobId", jobId);
            error.addProperty("message", message);
            server.broadcast(error);
        }

        @Override
        public void undoCompleted(int restored, int skipped, String note) {
            JsonObject done = new JsonObject();
            done.addProperty("type", "undoDone");
            done.addProperty("restored", restored);
            done.addProperty("skipped", skipped);
            if (note != null) {
                done.addProperty("note", note);
            }
            server.broadcast(done);
        }
    }

    private static final class PendingJob {
        final List<JsonObject> ops = new ArrayList<>();
    }
}
