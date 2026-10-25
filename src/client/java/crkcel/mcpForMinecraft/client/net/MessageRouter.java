package crkcel.mcpForMinecraft.client.net;

import com.google.gson.JsonArray;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.camera.FreecamController;
import crkcel.mcpForMinecraft.client.camera.ScreenshotService;
import crkcel.mcpForMinecraft.client.commands.CommandService;
import crkcel.mcpForMinecraft.client.jobs.BuildJob;
import crkcel.mcpForMinecraft.client.jobs.DecorAllowlist;
import crkcel.mcpForMinecraft.client.jobs.JobBounds;
import crkcel.mcpForMinecraft.client.jobs.JobExecutor;
import crkcel.mcpForMinecraft.client.jobs.JobSafety;
import crkcel.mcpForMinecraft.client.jobs.RecentJobs;
import crkcel.mcpForMinecraft.client.jobs.ResolvedDataOp;
import crkcel.mcpForMinecraft.client.jobs.ResolvedEntityOp;
import crkcel.mcpForMinecraft.client.jobs.ResolvedOp;
import crkcel.mcpForMinecraft.client.jobs.SkipSample;
import crkcel.mcpForMinecraft.client.jobs.UndoRecord;
import crkcel.mcpForMinecraft.client.jobs.placement.PlacementStrategy;
import crkcel.mcpForMinecraft.client.jobs.placement.StrategyDetector;
import crkcel.mcpForMinecraft.client.litematic.LitematicaCompat;
import crkcel.mcpForMinecraft.client.litematic.LitematicExporter;
import crkcel.mcpForMinecraft.client.palette.PaletteService;
import crkcel.mcpForMinecraft.client.session.SessionService;
import crkcel.mcpForMinecraft.client.survival.BaritoneCompat;
import crkcel.mcpForMinecraft.client.survival.SurvivalService;
import crkcel.mcpForMinecraft.client.util.Blocks;
import crkcel.mcpForMinecraft.client.util.GamePauseGuard;
import crkcel.mcpForMinecraft.client.world.WorldQueryService;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.nbt.TagParser;
import net.minecraft.resources.Identifier;
import net.minecraft.world.entity.EntityType;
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
    private static final int MAX_DATA_OPS = 2000;
    private static final int MAX_ENTITY_OPS = 512;
    private static final int MAX_SNBT_LENGTH = 8192;
    private static final int PENDING_SWEEP_TICKS = 100;
    private static final long PENDING_STALE_MILLIS = 30_000L;

    private final Minecraft mc;
    private final McpWebSocketServer server;
    private final PaletteService palette;
    private final ScreenshotService screenshots;
    private final GamePauseGuard pauseGuard;
    private final JobExecutor executor;
    private final WorldQueryService worldQuery;
    private final CommandService commands;
    private final SurvivalService survival;
    private final SessionService session;
    private final Map<String, PendingJob> pendingJobs = new ConcurrentHashMap<>();
    private int pendingSweep;

    public MessageRouter(
            Minecraft mc,
            McpWebSocketServer server,
            PaletteService palette,
            ScreenshotService screenshots,
            GamePauseGuard pauseGuard) {
        this.mc = mc;
        this.server = server;
        this.palette = palette;
        this.screenshots = screenshots;
        this.pauseGuard = pauseGuard;
        this.executor = new JobExecutor(mc, pauseGuard, new JobListener());
        this.worldQuery = new WorldQueryService(mc, server, executor);
        this.commands = new CommandService(mc, server, pauseGuard);
        this.survival = new SurvivalService(mc, server, pauseGuard);
        this.session = new SessionService(mc, server);
    }

    public void tick() {
        pauseGuard.tick();
        executor.tick();
        screenshots.tick();
        commands.tick();
        survival.tick();
        if (++pendingSweep >= PENDING_SWEEP_TICKS) {
            pendingSweep = 0;
            long cutoff = System.currentTimeMillis() - PENDING_STALE_MILLIS;
            pendingJobs.entrySet().removeIf(entry -> entry.getValue().isStale(cutoff));
        }
    }

    /** The MCP bridge disconnected: stop work, keep undo/recent history. */
    public void onBridgeDisconnect() {
        mc.execute(() -> {
            pendingJobs.clear();
            executor.abortForBridge();
            screenshots.abort();
            commands.onBridgeDisconnect();
            survival.onBridgeDisconnect();
            FreecamController.setActive(false);
        });
    }

    /** The game left the world or the client is stopping: full reset. */
    public void onGameDisconnect() {
        mc.execute(() -> {
            pendingJobs.clear();
            executor.resetAll();
            screenshots.abort();
            commands.onGameDisconnect();
            survival.onGameDisconnect();
            FreecamController.setActive(false);
        });
    }

    public void handle(WebSocket connection, JsonObject message) {
        String type = message.get("type").getAsString();
        switch (type) {
            case "playerState", "status" -> playerState(connection, requestId(message));
            case "buildJob" -> onBuildChunk(connection, message);
            case "exportJob" -> onExportChunk(connection, message);
            case "cancelJob" -> {
                String requestId = requestId(message);
                String jobId = message.has("jobId") && !message.get("jobId").isJsonNull()
                        ? message.get("jobId").getAsString()
                        : null;
                if (jobId == null) {
                    pendingJobs.clear();
                } else {
                    pendingJobs.remove(jobId);
                }
                mc.execute(() -> {
                    boolean ok = executor.cancel(jobId);
                    JsonObject result = new JsonObject();
                    result.addProperty("type", "cancelResult");
                    if (requestId != null) {
                        result.addProperty("requestId", requestId);
                    }
                    result.addProperty("ok", ok);
                    server.send(connection, result);
                });
            }
            case "undo" -> mc.execute(() -> {
                JobExecutor.UndoStart start = executor.undo(requestId(message));
                if (!start.ok()) {
                    server.send(connection, McpWebSocketServer.error(requestId(message), start.reason()));
                }
            });
            case "paletteQuery" -> paletteQuery(connection, message);
            case "screenshot" -> screenshots.request(connection, requestId(message), message);
            case "worldQuery" -> worldQuery.handle(connection, message);
            case "command" -> commands.handle(connection, message);
            case "survival" -> survival.handle(connection, message);
            case "session" -> session.handle(connection, message);
            case "jobHistory" -> jobHistory(connection, message);
            case "ping" -> {
                JsonObject pong = new JsonObject();
                pong.addProperty("type", "pong");
                server.send(connection, pong);
            }
            default -> server.send(connection, McpWebSocketServer.error(
                    requestId(message), "unknown message type: " + type));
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
            supports.addProperty("litematicExport", true);
            supports.addProperty("survival", true);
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
        }
        result.addProperty("paused", mc.isPaused());
        result.addProperty("litematica", LitematicaCompat.isLoaded());
        result.addProperty("windowActive", mc.isWindowActive());
        result.addProperty("serverPaused", isServerPaused());
        result.addProperty("pauseSuppressed", pauseGuard.isSuppressed());
        result.addProperty("pauseOnLostFocus", pauseGuard.currentPauseOnLostFocus());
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

    private void onBuildChunk(WebSocket connection, JsonObject message) {
        String jobId = message.has("jobId") ? message.get("jobId").getAsString() : null;
        if (jobId == null || jobId.isBlank()) {
            server.send(connection, McpWebSocketServer.error(requestId(message), "missing jobId"));
            return;
        }
        PendingJob.Snapshot snapshot = accumulate(message, jobId);
        if (snapshot == null) {
            return;
        }
        String commandRequestId = requestId(message);
        if (snapshot.ops().isEmpty() && snapshot.dataOps().isEmpty() && snapshot.entityOps().isEmpty()) {
            JsonObject error = McpWebSocketServer.error(commandRequestId, "empty_job", "empty job");
            error.addProperty("jobId", jobId);
            server.send(connection, error);
            return;
        }
        if (snapshot.dataOps().size() > MAX_DATA_OPS) {
            JsonObject error = McpWebSocketServer.error(
                    commandRequestId, "too_many_data_ops", "more than " + MAX_DATA_OPS + " block entity ops");
            error.addProperty("jobId", jobId);
            server.send(connection, error);
            return;
        }
        if (snapshot.entityOps().size() > MAX_ENTITY_OPS) {
            JsonObject error = McpWebSocketServer.error(
                    commandRequestId, "too_many_entities", "more than " + MAX_ENTITY_OPS + " entity ops");
            error.addProperty("jobId", jobId);
            server.send(connection, error);
            return;
        }
        List<JsonObject> rawOps = snapshot.ops();
        List<JsonObject> rawDataOps = snapshot.dataOps();
        List<JsonObject> rawEntityOps = snapshot.entityOps();
        BlockPos origin = snapshot.origin();
        mc.execute(() -> {
            ResolvedJob resolved = resolveJob(rawOps, rawDataOps, rawEntityOps);
            List<ResolvedOp> ops = resolved.ops();
            List<ResolvedDataOp> dataOps = resolved.dataOps();
            List<ResolvedEntityOp> entityOps = resolved.entityOps();
            int invalid = resolved.invalid();
            List<String> invalidSamples = resolved.invalidSamples();
            int invalidData = resolved.invalidData();
            List<String> invalidDataSamples = resolved.invalidDataSamples();
            int invalidEntities = resolved.invalidEntities();
            List<String> invalidEntitySamples = resolved.invalidEntitySamples();

            if (ops.isEmpty() && dataOps.isEmpty() && entityOps.isEmpty()) {
                JsonObject error = McpWebSocketServer.error(
                        commandRequestId, "invalid_job", "no valid blocks or decorations in job");
                error.addProperty("jobId", jobId);
                server.send(connection, error);
                return;
            }

            PlacementStrategy detected = StrategyDetector.detect(mc);
            if (!entityOps.isEmpty() && detected != null && "command".equals(detected.id())) {
                JsonObject error = McpWebSocketServer.error(
                        commandRequestId,
                        "entity_unsupported_command",
                        "decoration entities require the direct (singleplayer) placement strategy");
                error.addProperty("jobId", jobId);
                server.send(connection, error);
                return;
            }

            JobBounds bounds = JobBounds.ofDecor(ops, dataOps, entityOps);
            JobSafety safety = JobSafety.inspect(mc, ops, entityOps, bounds);
            int total = ops.size() + dataOps.size() + entityOps.size();
            JsonObject queued = new JsonObject();
            queued.addProperty("type", "jobQueued");
            queued.addProperty("jobId", jobId);
            queued.addProperty("total", total);
            queued.addProperty("dataTotal", dataOps.size());
            queued.addProperty("entityTotal", entityOps.size());
            queued.addProperty("invalid", invalid);
            queued.addProperty("invalidData", invalidData);
            queued.addProperty("invalidEntities", invalidEntities);
            JsonArray samples = new JsonArray();
            invalidSamples.forEach(samples::add);
            queued.add("invalidSamples", samples);
            JsonArray dataSamples = new JsonArray();
            invalidDataSamples.forEach(dataSamples::add);
            queued.add("invalidDataSamples", dataSamples);
            JsonArray entitySamples = new JsonArray();
            invalidEntitySamples.forEach(entitySamples::add);
            queued.add("invalidEntitySamples", entitySamples);
            addOrigin(queued, origin);
            addBounds(queued, bounds);
            addWarnings(queued, safety.warnings());
            queued.add("safety", safety.toJson());
            server.send(connection, queued);
            String dimension = mc.level == null ? "unknown" : mc.level.dimension().identifier().toString();
            executor.submit(new BuildJob(
                    jobId,
                    dimension,
                    ops,
                    dataOps,
                    entityOps,
                    List.of(),
                    List.of(),
                    false,
                    origin,
                    bounds,
                    safety,
                    System.currentTimeMillis()));
        });
    }

    /**
     * Turns a streamed build/export job into a .litematic projection file. Needs no
     * build permission, so it also serves as the fallback when placement is refused.
     */
    private void onExportChunk(WebSocket connection, JsonObject message) {
        String jobId = message.has("jobId") ? message.get("jobId").getAsString() : null;
        if (jobId == null || jobId.isBlank()) {
            server.send(connection, McpWebSocketServer.error(requestId(message), "missing jobId"));
            return;
        }
        PendingJob.Snapshot snapshot = accumulate(message, jobId);
        if (snapshot == null) {
            return;
        }
        String commandRequestId = requestId(message);
        if (snapshot.ops().isEmpty() && snapshot.dataOps().isEmpty() && snapshot.entityOps().isEmpty()) {
            JsonObject error = McpWebSocketServer.error(commandRequestId, "empty_job", "empty job");
            error.addProperty("jobId", jobId);
            server.send(connection, error);
            return;
        }
        String requestedName = message.has("name") && !message.get("name").isJsonNull()
                ? message.get("name").getAsString()
                : "mcp-" + jobId;
        boolean autoLoad = !message.has("autoLoad") || message.get("autoLoad").getAsBoolean();
        List<JsonObject> rawOps = snapshot.ops();
        List<JsonObject> rawDataOps = snapshot.dataOps();
        List<JsonObject> rawEntityOps = snapshot.entityOps();
        long startedAt = System.currentTimeMillis();
        mc.execute(() -> {
            ResolvedJob resolved = resolveJob(rawOps, rawDataOps, rawEntityOps);
            if (resolved.ops().isEmpty() && resolved.dataOps().isEmpty() && resolved.entityOps().isEmpty()) {
                JsonObject error = McpWebSocketServer.error(
                        commandRequestId, "invalid_job", "no valid blocks or decorations in job");
                error.addProperty("jobId", jobId);
                server.send(connection, error);
                return;
            }
            try {
                LitematicExporter.ExportResult result = LitematicExporter.export(
                        mc, requestedName, autoLoad, resolved.ops(), resolved.dataOps(), resolved.entityOps());
                recordExport(jobId, result, startedAt);
                JsonObject json = new JsonObject();
                json.addProperty("type", "exportResult");
                if (commandRequestId != null) {
                    json.addProperty("requestId", commandRequestId);
                }
                json.addProperty("jobId", jobId);
                json.addProperty("name", result.name());
                json.addProperty("file", result.file().toString());
                json.addProperty("bytes", result.bytes());
                json.addProperty("blocks", result.blocks());
                json.addProperty("nonAir", result.nonAir());
                json.addProperty("air", result.air());
                json.addProperty("tileEntities", result.tileEntities());
                json.addProperty("entities", result.entities());
                json.addProperty("paletteSize", result.paletteSize());
                json.addProperty("sizeX", result.sizeX());
                json.addProperty("sizeY", result.sizeY());
                json.addProperty("sizeZ", result.sizeZ());
                JsonArray originArray = new JsonArray();
                originArray.add(result.origin().getX());
                originArray.add(result.origin().getY());
                originArray.add(result.origin().getZ());
                json.add("origin", originArray);
                json.add("bbox", result.bounds().toJson());
                json.addProperty("litematica", result.litematicaLoaded());
                json.addProperty("projectionLoaded", result.projectionLoaded());
                if (result.projectionNote() != null) {
                    json.addProperty("projectionNote", result.projectionNote());
                }
                json.addProperty("invalid", resolved.invalid());
                json.addProperty("invalidData", resolved.invalidData());
                json.addProperty("invalidEntities", resolved.invalidEntities());
                addWarnings(json, result.warnings());
                server.send(connection, json);
            } catch (Exception e) {
                String reason = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
                JsonObject error = McpWebSocketServer.error(commandRequestId, "export_failed", reason);
                error.addProperty("jobId", jobId);
                server.send(connection, error);
            }
        });
    }

    private void recordExport(String jobId, LitematicExporter.ExportResult result, long startedAt) {
        String dimension = mc.level == null ? "unknown" : mc.level.dimension().identifier().toString();
        executor.recentJobs().add(new RecentJobs.Entry(
                jobId,
                "export",
                dimension,
                "litematic",
                result.origin(),
                result.bounds(),
                result.blocks() + result.tileEntities() + result.entities(),
                result.nonAir() + result.tileEntities() + result.entities(),
                0,
                Map.of(),
                List.of(),
                0,
                System.currentTimeMillis() - startedAt,
                result.name() + " (" + result.relativePath() + ")",
                "exported",
                false,
                executor.undoDepth(),
                startedAt,
                mc.isPaused(),
                false,
                mc.isWindowActive(),
                isServerPaused(),
                pauseGuard.isSuppressed(),
                result.warnings()));
    }

    /** Feeds one streamed frame into the job accumulator; returns the snapshot on the final frame. */
    private PendingJob.Snapshot accumulate(JsonObject message, String jobId) {
        PendingJob pending = pendingJobs.computeIfAbsent(jobId, _ -> new PendingJob());
        int seq = -1;
        if (message.has("seq")) {
            try {
                seq = message.get("seq").getAsInt();
            } catch (RuntimeException ignored) {
                // keep -1
            }
        }
        if (seq == 0) {
            pending.reset();
        }
        if (message.has("origin") && !message.get("origin").isJsonNull()) {
            try {
                JsonArray originArray = message.getAsJsonArray("origin");
                if (originArray.size() == 3) {
                    pending.setOriginIfAbsent(new BlockPos(
                            originArray.get(0).getAsInt(),
                            originArray.get(1).getAsInt(),
                            originArray.get(2).getAsInt()));
                }
            } catch (RuntimeException e) {
                LOGGER.warn("ignoring invalid job origin", e);
            }
        }
        if (message.has("ops") && message.get("ops").isJsonArray()) {
            JsonArray blockTable = message.has("blockTable") && message.get("blockTable").isJsonArray()
                    ? message.getAsJsonArray("blockTable")
                    : null;
            pending.addOps(message.getAsJsonArray("ops"), blockTable);
        }
        if (message.has("dataOps") && message.get("dataOps").isJsonArray()) {
            pending.addDataOps(message.getAsJsonArray("dataOps"));
        }
        if (message.has("entityOps") && message.get("entityOps").isJsonArray()) {
            pending.addEntityOps(message.getAsJsonArray("entityOps"));
        }
        pending.touch();
        boolean last = message.has("last") && message.get("last").getAsBoolean();
        if (!last) {
            return null;
        }
        PendingJob.Snapshot snapshot = pending.snapshotAndClear();
        pendingJobs.remove(jobId);
        return snapshot;
    }

    private record ResolvedJob(
            List<ResolvedOp> ops,
            List<ResolvedDataOp> dataOps,
            List<ResolvedEntityOp> entityOps,
            int invalid,
            List<String> invalidSamples,
            int invalidData,
            List<String> invalidDataSamples,
            int invalidEntities,
            List<String> invalidEntitySamples) {
    }

    /** Validates raw ops against the registries; must run on the client thread. */
    private ResolvedJob resolveJob(
            List<JsonObject> rawOps,
            List<JsonObject> rawDataOps,
            List<JsonObject> rawEntityOps) {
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

        List<ResolvedDataOp> dataOps = new ArrayList<>(rawDataOps.size());
        List<String> invalidDataSamples = new ArrayList<>();
        int invalidData = 0;
        for (JsonObject raw : rawDataOps) {
            try {
                int x = raw.get("x").getAsInt();
                int y = raw.get("y").getAsInt();
                int z = raw.get("z").getAsInt();
                String nbt = raw.get("nbt").getAsString();
                if (nbt.length() > MAX_SNBT_LENGTH) {
                    throw new IllegalArgumentException("NBT is longer than " + MAX_SNBT_LENGTH + " characters");
                }
                CompoundTag tag = TagParser.parseCompoundFully(nbt);
                dataOps.add(new ResolvedDataOp(new BlockPos(x, y, z), tag));
            } catch (Exception e) {
                invalidData++;
                if (invalidDataSamples.size() < MAX_INVALID_REPORTED) {
                    invalidDataSamples.add(describe(raw, e));
                }
            }
        }

        List<ResolvedEntityOp> entityOps = new ArrayList<>(rawEntityOps.size());
        List<String> invalidEntitySamples = new ArrayList<>();
        int invalidEntities = 0;
        for (JsonObject raw : rawEntityOps) {
            try {
                int x = raw.get("x").getAsInt();
                int y = raw.get("y").getAsInt();
                int z = raw.get("z").getAsInt();
                Identifier id = Identifier.tryParse(raw.get("type").getAsString());
                if (id == null || !BuiltInRegistries.ENTITY_TYPE.containsKey(id)) {
                    throw new IllegalArgumentException("unknown entity type");
                }
                String typeId = id.toString();
                if (!DecorAllowlist.allows(typeId)) {
                    throw new IllegalArgumentException("entity type is not allowed for decorations");
                }
                EntityType<?> type = BuiltInRegistries.ENTITY_TYPE.getValue(id);
                String nbt = raw.has("nbt") && !raw.get("nbt").isJsonNull()
                        ? raw.get("nbt").getAsString()
                        : "{}";
                if (nbt.length() > MAX_SNBT_LENGTH) {
                    throw new IllegalArgumentException("NBT is longer than " + MAX_SNBT_LENGTH + " characters");
                }
                CompoundTag tag = TagParser.parseCompoundFully(nbt);
                float yaw = raw.has("yaw") && !raw.get("yaw").isJsonNull() ? raw.get("yaw").getAsFloat() : 0f;
                float pitch = raw.has("pitch") && !raw.get("pitch").isJsonNull() ? raw.get("pitch").getAsFloat() : 0f;
                Direction facing = null;
                if (raw.has("facing") && !raw.get("facing").isJsonNull()) {
                    facing = Direction.byName(raw.get("facing").getAsString());
                    if (facing == null) {
                        throw new IllegalArgumentException("invalid entity facing");
                    }
                }
                entityOps.add(new ResolvedEntityOp(
                        typeId,
                        type,
                        new BlockPos(x, y, z),
                        yaw,
                        pitch,
                        facing,
                        tag));
            } catch (Exception e) {
                invalidEntities++;
                if (invalidEntitySamples.size() < MAX_INVALID_REPORTED) {
                    invalidEntitySamples.add(describe(raw, e));
                }
            }
        }
        return new ResolvedJob(
                List.copyOf(ops),
                List.copyOf(dataOps),
                List.copyOf(entityOps),
                invalid,
                List.copyOf(invalidSamples),
                invalidData,
                List.copyOf(invalidDataSamples),
                invalidEntities,
                List.copyOf(invalidEntitySamples));
    }

    private static String describe(JsonObject raw, Exception error) {
        String message = error.getMessage() == null ? error.getClass().getSimpleName() : error.getMessage();
        String text = raw.toString();
        if (text.length() > 160) {
            text = text.substring(0, 160) + "…";
        }
        return message + ": " + text;
    }

    private void jobHistory(WebSocket connection, JsonObject message) {
        String requestId = requestId(message);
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

    private boolean isServerPaused() {
        return mc.getSingleplayerServer() != null && mc.getSingleplayerServer().isPaused();
    }

    private static void addOrigin(JsonObject target, BlockPos origin) {
        if (origin == null) {
            target.add("origin", JsonNull.INSTANCE);
            return;
        }
        JsonArray array = new JsonArray();
        array.add(origin.getX());
        array.add(origin.getY());
        array.add(origin.getZ());
        target.add("origin", array);
    }

    private static void addBounds(JsonObject target, JobBounds bounds) {
        if (bounds == null) {
            target.add("bbox", JsonNull.INSTANCE);
        } else {
            target.add("bbox", bounds.toJson());
        }
    }

    private static void addUndoBounds(JsonObject target, JobBounds bounds) {
        if (bounds == null) {
            target.add("undoBbox", JsonNull.INSTANCE);
        } else {
            target.add("undoBbox", bounds.toJson());
        }
    }

    private static void addWarnings(JsonObject target, List<String> warnings) {
        JsonArray array = new JsonArray();
        if (warnings != null) {
            warnings.forEach(array::add);
        }
        target.add("warnings", array);
    }

    private static void addSkipStats(
            JsonObject target,
            Map<String, Integer> reasons,
            List<SkipSample> samples,
            int unverified) {
        JsonObject reasonObject = new JsonObject();
        if (reasons != null) {
            reasons.entrySet().stream()
                    .sorted(Map.Entry.comparingByKey())
                    .forEach(entry -> reasonObject.addProperty(entry.getKey(), entry.getValue()));
        }
        target.add("skipReasons", reasonObject);
        JsonArray sampleArray = new JsonArray();
        if (samples != null) {
            samples.forEach(sample -> sampleArray.add(sample.toJson()));
        }
        target.add("skippedSamples", sampleArray);
        target.addProperty("unverified", unverified);
    }

    private final class JobListener implements JobExecutor.Listener {
        @Override
        public void accepted(JobExecutor.JobAccepted accepted) {
            JsonObject json = new JsonObject();
            json.addProperty("type", "jobAccepted");
            json.addProperty("jobId", accepted.jobId());
            json.addProperty("strategy", accepted.strategy());
            json.addProperty("total", accepted.total());
            json.addProperty("dataTotal", accepted.dataTotal());
            json.addProperty("entityTotal", accepted.entityTotal());
            json.addProperty("undo", accepted.undo());
            addOrigin(json, accepted.origin());
            addBounds(json, accepted.bounds());
            addWarnings(json, accepted.warnings());
            if (accepted.safety() != null) {
                json.add("safety", accepted.safety().toJson());
            }
            server.broadcast(json);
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
        public void completed(JobExecutor.JobOutcome outcome) {
            JsonObject done = new JsonObject();
            done.addProperty("type", "jobDone");
            done.addProperty("jobId", outcome.jobId());
            done.addProperty("strategy", outcome.strategy());
            done.addProperty("total", outcome.total());
            done.addProperty("placed", outcome.placed());
            done.addProperty("skipped", outcome.skipped());
            done.addProperty("dataApplied", outcome.dataApplied());
            done.addProperty("entitiesApplied", outcome.entitiesApplied());
            done.addProperty("millis", outcome.millis());
            if (outcome.note() != null) {
                done.addProperty("note", outcome.note());
            }
            addSkipStats(done, outcome.skipReasons(), outcome.skippedSamples(), outcome.unverified());
            addWarnings(done, outcome.warnings());
            done.addProperty("undoAvailable", outcome.undoAvailable());
            done.addProperty("undoDepth", outcome.undoDepth());
            addUndoBounds(done, outcome.undoBbox());
            addOrigin(done, outcome.origin());
            addBounds(done, outcome.bounds());
            done.addProperty("paused", outcome.paused());
            done.addProperty("pausedDuringJob", outcome.pausedDuringJob());
            done.addProperty("windowActive", outcome.windowActive());
            done.addProperty("serverPaused", outcome.serverPaused());
            done.addProperty("pauseSuppressed", outcome.pauseSuppressed());
            done.addProperty("viewMayBeStale", outcome.viewMayBeStale());
            server.broadcast(done);
        }

        @Override
        public void failed(JobExecutor.JobFailure failure) {
            JsonObject error = new JsonObject();
            error.addProperty("type", "jobError");
            error.addProperty("jobId", failure.jobId());
            error.addProperty("message", failure.message());
            error.addProperty("code", failure.code());
            if (failure.requestId() != null) {
                error.addProperty("requestId", failure.requestId());
            }
            addOrigin(error, failure.origin());
            addBounds(error, failure.bounds());
            error.addProperty("placed", failure.placed());
            error.addProperty("skipped", failure.skipped());
            error.addProperty("dataApplied", failure.dataApplied());
            error.addProperty("entitiesApplied", failure.entitiesApplied());
            addSkipStats(error, failure.skipReasons(), failure.skippedSamples(), failure.unverified());
            addWarnings(error, failure.warnings());
            error.addProperty("undoAvailable", failure.undoAvailable());
            error.addProperty("undoDepth", failure.undoDepth());
            server.broadcast(error);
        }

        @Override
        public void undoCompleted(JobExecutor.UndoOutcome outcome) {
            JsonObject done = new JsonObject();
            done.addProperty("type", "undoDone");
            if (outcome.undoneJobId() != null) {
                done.addProperty("jobId", outcome.undoneJobId());
            }
            if (outcome.requestId() != null) {
                done.addProperty("requestId", outcome.requestId());
            }
            done.addProperty("restored", outcome.restored());
            done.addProperty("skipped", outcome.skipped());
            done.addProperty("dataApplied", outcome.dataApplied());
            done.addProperty("entitiesApplied", outcome.entitiesApplied());
            if (outcome.note() != null) {
                done.addProperty("note", outcome.note());
            }
            addSkipStats(done, outcome.skipReasons(), outcome.skippedSamples(), outcome.unverified());
            addBounds(done, outcome.bbox());
            done.addProperty("undoDepth", outcome.undoDepth());
            addUndoBounds(done, outcome.undoBbox());
            done.addProperty("partial", outcome.partial());
            done.addProperty("popped", outcome.popped());
            done.addProperty("paused", outcome.paused());
            done.addProperty("windowActive", outcome.windowActive());
            done.addProperty("serverPaused", outcome.serverPaused());
            done.addProperty("pauseSuppressed", outcome.pauseSuppressed());
            server.broadcast(done);
        }
    }

    private static final class PendingJob {
        record Snapshot(
                List<JsonObject> ops,
                List<JsonObject> dataOps,
                List<JsonObject> entityOps,
                BlockPos origin) {
        }

        private final List<JsonObject> ops = new ArrayList<>();
        private final List<JsonObject> dataOps = new ArrayList<>();
        private final List<JsonObject> entityOps = new ArrayList<>();
        private BlockPos origin;
        private long lastSeen = System.currentTimeMillis();

        synchronized void reset() {
            ops.clear();
            dataOps.clear();
            entityOps.clear();
            origin = null;
            lastSeen = System.currentTimeMillis();
        }

        synchronized void addOps(JsonArray array, JsonArray blockTable) {
            for (int i = 0; i < array.size(); i++) {
                var element = array.get(i);
                try {
                    if (element.isJsonArray()) {
                        JsonArray packed = element.getAsJsonArray();
                        JsonObject op = new JsonObject();
                        op.addProperty("x", packed.get(0).getAsInt());
                        op.addProperty("y", packed.get(1).getAsInt());
                        op.addProperty("z", packed.get(2).getAsInt());
                        int index = packed.get(3).getAsInt();
                        String block = blockTable != null && index >= 0 && index < blockTable.size()
                                ? blockTable.get(index).getAsString()
                                : "";
                        op.addProperty("block", block);
                        ops.add(op);
                    } else {
                        ops.add(element.getAsJsonObject());
                    }
                } catch (RuntimeException e) {
                    // One malformed op must not poison the whole streamed frame:
                    // fail the element only so the job's accumulated ops stay valid.
                }
            }
            lastSeen = System.currentTimeMillis();
        }

        synchronized void addDataOps(JsonArray array) {
            for (int i = 0; i < array.size(); i++) {
                try {
                    dataOps.add(array.get(i).getAsJsonObject());
                } catch (RuntimeException e) {
                    // One malformed op must not poison the whole streamed frame.
                }
            }
            lastSeen = System.currentTimeMillis();
        }

        synchronized void addEntityOps(JsonArray array) {
            for (int i = 0; i < array.size(); i++) {
                try {
                    entityOps.add(array.get(i).getAsJsonObject());
                } catch (RuntimeException e) {
                    // One malformed op must not poison the whole streamed frame.
                }
            }
            lastSeen = System.currentTimeMillis();
        }

        synchronized void setOriginIfAbsent(BlockPos pos) {
            if (origin == null) {
                origin = pos;
            }
        }

        synchronized void touch() {
            lastSeen = System.currentTimeMillis();
        }

        synchronized boolean isStale(long cutoff) {
            return lastSeen < cutoff;
        }

        synchronized Snapshot snapshotAndClear() {
            Snapshot snapshot = new Snapshot(
                    List.copyOf(ops),
                    List.copyOf(dataOps),
                    List.copyOf(entityOps),
                    origin);
            ops.clear();
            dataOps.clear();
            entityOps.clear();
            origin = null;
            return snapshot;
        }
    }
}
