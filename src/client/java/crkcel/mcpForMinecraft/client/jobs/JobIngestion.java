package crkcel.mcpForMinecraft.client.jobs;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.jobs.placement.PlacementStrategy;
import crkcel.mcpForMinecraft.client.jobs.placement.StrategyDetector;
import crkcel.mcpForMinecraft.client.litematic.LitematicExporter;
import crkcel.mcpForMinecraft.client.net.McpWebSocketServer;
import crkcel.mcpForMinecraft.client.net.Responses;
import crkcel.mcpForMinecraft.client.util.Blocks;
import crkcel.mcpForMinecraft.client.util.ClientState;
import net.minecraft.client.Minecraft;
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
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * The build/export job ingestion pipeline: streamed-frame accumulation, registry
 * validation, safety inspection and submission to the {@link JobExecutor}.
 * Lives on the WS thread up to the final frame, then marshals onto the client
 * thread for resolution and submission.
 */
public final class JobIngestion {
    private static final Logger LOGGER = LoggerFactory.getLogger("mcp-for-minecraft/router");
    private static final int MAX_INVALID_REPORTED = 5;
    private static final int MAX_DATA_OPS = 2000;
    private static final int MAX_ENTITY_OPS = 512;
    private static final int MAX_SNBT_LENGTH = 8192;
    private static final int PENDING_SWEEP_TICKS = 100;
    private static final long PENDING_STALE_MILLIS = 30_000L;

    private final Minecraft mc;
    private final McpWebSocketServer server;
    private final JobExecutor executor;
    private final Map<String, PendingJob> pendingJobs = new ConcurrentHashMap<>();
    private int pendingSweep;

    public JobIngestion(Minecraft mc, McpWebSocketServer server, JobExecutor executor) {
        this.mc = mc;
        this.server = server;
        this.executor = executor;
    }

    /** Periodic sweep of abandoned accumulators; call once per client tick. */
    public void tick() {
        if (++pendingSweep >= PENDING_SWEEP_TICKS) {
            pendingSweep = 0;
            long cutoff = System.currentTimeMillis() - PENDING_STALE_MILLIS;
            pendingJobs.entrySet().removeIf(entry -> entry.getValue().isStale(cutoff));
        }
    }

    /** Drops the pending accumulator (cancel): all frames, or one specific job. */
    public void clearPending(String jobId) {
        if (jobId == null) {
            pendingJobs.clear();
        } else {
            pendingJobs.remove(jobId);
        }
    }

    /** Drops every pending accumulator (bridge disconnect / game disconnect). */
    public void clearAllPending() {
        pendingJobs.clear();
    }

    public void onBuildChunk(WebSocket connection, JsonObject message) {
        String jobId = message.has("jobId") ? message.get("jobId").getAsString() : null;
        if (jobId == null || jobId.isBlank()) {
            server.send(connection, Responses.error(Responses.requestId(message), "missing jobId"));
            return;
        }
        PendingJob.Snapshot snapshot = accumulate(message, jobId);
        if (snapshot == null) {
            return;
        }
        String commandRequestId = Responses.requestId(message);
        if (snapshot.ops().isEmpty()
                && snapshot.dataOps().isEmpty()
                && snapshot.entityOps().isEmpty()
                && snapshot.removeEntities().isEmpty()) {
            JsonObject error = Responses.error(commandRequestId, "empty_job", "empty job");
            error.addProperty("jobId", jobId);
            server.send(connection, error);
            return;
        }
        if (snapshot.dataOps().size() > MAX_DATA_OPS) {
            JsonObject error = Responses.error(
                    commandRequestId, "too_many_data_ops", "more than " + MAX_DATA_OPS + " block entity ops");
            error.addProperty("jobId", jobId);
            server.send(connection, error);
            return;
        }
        if (snapshot.entityOps().size() > MAX_ENTITY_OPS) {
            JsonObject error = Responses.error(
                    commandRequestId, "too_many_entities", "more than " + MAX_ENTITY_OPS + " entity ops");
            error.addProperty("jobId", jobId);
            server.send(connection, error);
            return;
        }
        if (snapshot.removeEntities().size() > MAX_ENTITY_OPS) {
            JsonObject error = Responses.error(
                    commandRequestId, "too_many_remove_entities", "more than " + MAX_ENTITY_OPS + " entity removals");
            error.addProperty("jobId", jobId);
            server.send(connection, error);
            return;
        }
        List<JsonObject> rawOps = snapshot.ops();
        List<JsonObject> rawDataOps = snapshot.dataOps();
        List<JsonObject> rawEntityOps = snapshot.entityOps();
        List<String> rawRemoveEntities = snapshot.removeEntities();
        BlockPos origin = snapshot.origin();
        mc.execute(() -> {
            ResolvedJob resolved = resolveJob(rawOps, rawDataOps, rawEntityOps);
            List<ResolvedOp> ops = resolved.ops();
            List<ResolvedDataOp> dataOps = resolved.dataOps();
            List<ResolvedEntityOp> entityOps = resolved.entityOps();
            List<UUID> removeEntities = new ArrayList<>(rawRemoveEntities.size());
            int invalidEntities = resolved.invalidEntities();
            List<String> invalidEntitySamples = new ArrayList<>(resolved.invalidEntitySamples());
            for (String rawUuid : rawRemoveEntities) {
                try {
                    removeEntities.add(UUID.fromString(rawUuid));
                } catch (IllegalArgumentException e) {
                    invalidEntities++;
                    if (invalidEntitySamples.size() < MAX_INVALID_REPORTED) {
                        invalidEntitySamples.add("invalid removeEntity UUID: " + rawUuid);
                    }
                }
            }
            int invalid = resolved.invalid();
            List<String> invalidSamples = resolved.invalidSamples();
            int invalidData = resolved.invalidData();
            List<String> invalidDataSamples = resolved.invalidDataSamples();

            if (ops.isEmpty() && dataOps.isEmpty() && entityOps.isEmpty() && removeEntities.isEmpty()) {
                JsonObject error = Responses.error(
                        commandRequestId, "invalid_job", "no valid blocks or decorations in job");
                error.addProperty("jobId", jobId);
                server.send(connection, error);
                return;
            }

            PlacementStrategy detected = StrategyDetector.detect(mc);
            if ((!entityOps.isEmpty() || !removeEntities.isEmpty())
                    && detected != null
                    && "command".equals(detected.id())) {
                JsonObject error = Responses.error(
                        commandRequestId,
                        "entity_unsupported_command",
                        "decoration entities require the direct (singleplayer) placement strategy");
                error.addProperty("jobId", jobId);
                server.send(connection, error);
                return;
            }

            JobBounds bounds = JobBounds.ofDecor(ops, dataOps, entityOps);
            JobSafety safety = JobSafety.inspect(mc, ops, entityOps, bounds);
            int total = ops.size() + dataOps.size() + entityOps.size() + removeEntities.size();
            JsonObject queued = new JsonObject();
            queued.addProperty("type", "jobQueued");
            queued.addProperty("jobId", jobId);
            queued.addProperty("total", total);
            queued.addProperty("dataTotal", dataOps.size());
            queued.addProperty("entityTotal", entityOps.size());
            queued.addProperty("removeEntityTotal", removeEntities.size());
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
            JobProtocol.addOrigin(queued, origin);
            JobProtocol.addBounds(queued, bounds);
            JobProtocol.addWarnings(queued, safety.warnings());
            queued.add("safety", safety.toJson());
            server.send(connection, queued);
            String dimension = ClientState.dimensionId(mc);
            executor.submit(new BuildJob(
                    jobId,
                    dimension,
                    ops,
                    dataOps,
                    entityOps,
                    removeEntities,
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
    public void onExportChunk(WebSocket connection, JsonObject message) {
        String jobId = message.has("jobId") ? message.get("jobId").getAsString() : null;
        if (jobId == null || jobId.isBlank()) {
            server.send(connection, Responses.error(Responses.requestId(message), "missing jobId"));
            return;
        }
        PendingJob.Snapshot snapshot = accumulate(message, jobId);
        if (snapshot == null) {
            return;
        }
        String commandRequestId = Responses.requestId(message);
        if (snapshot.ops().isEmpty() && snapshot.dataOps().isEmpty() && snapshot.entityOps().isEmpty()) {
            JsonObject error = Responses.error(commandRequestId, "empty_job", "empty job");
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
                JsonObject error = Responses.error(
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
                JobProtocol.addWarnings(json, result.warnings());
                server.send(connection, json);
            } catch (Exception e) {
                String reason = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
                JsonObject error = Responses.error(commandRequestId, "export_failed", reason);
                error.addProperty("jobId", jobId);
                server.send(connection, error);
            }
        });
    }

    private void recordExport(String jobId, LitematicExporter.ExportResult result, long startedAt) {
        String dimension = ClientState.dimensionId(mc);
        executor.recentJobs().add(RecentJobs.Entry.builder()
                .jobId(jobId)
                .kind("export")
                .dimension(dimension)
                .strategy("litematic")
                .origin(result.origin())
                .bounds(result.bounds())
                .total(result.blocks() + result.tileEntities() + result.entities())
                .placed(result.nonAir() + result.tileEntities() + result.entities())
                .millis(System.currentTimeMillis() - startedAt)
                .note(result.name() + " (" + result.relativePath() + ")")
                .status("exported")
                .undoDepth(executor.undoDepth())
                .createdAt(startedAt)
                .warnings(result.warnings())
                .build());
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
        if (message.has("removeEntities") && message.get("removeEntities").isJsonArray()) {
            pending.addRemoveEntities(message.getAsJsonArray("removeEntities"));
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

    public record ResolvedJob(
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
    public ResolvedJob resolveJob(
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

    private static final class PendingJob {
        record Snapshot(
                List<JsonObject> ops,
                List<JsonObject> dataOps,
                List<JsonObject> entityOps,
                List<String> removeEntities,
                BlockPos origin) {
        }

        private final List<JsonObject> ops = new ArrayList<>();
        private final List<JsonObject> dataOps = new ArrayList<>();
        private final List<JsonObject> entityOps = new ArrayList<>();
        private final List<String> removeEntities = new ArrayList<>();
        private BlockPos origin;
        private long lastSeen = System.currentTimeMillis();

        synchronized void reset() {
            ops.clear();
            dataOps.clear();
            entityOps.clear();
            removeEntities.clear();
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

        synchronized void addRemoveEntities(JsonArray array) {
            for (int i = 0; i < array.size(); i++) {
                try {
                    String uuid = array.get(i).getAsString();
                    if (uuid != null && !uuid.isBlank()) {
                        removeEntities.add(uuid);
                    }
                } catch (RuntimeException e) {
                    // One malformed entry must not poison the whole streamed frame.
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
                    List.copyOf(removeEntities),
                    origin);
            ops.clear();
            dataOps.clear();
            entityOps.clear();
            removeEntities.clear();
            origin = null;
            return snapshot;
        }
    }
}
