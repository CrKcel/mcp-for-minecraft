package crkcel.mcpForMinecraft.client.world;

import com.google.gson.JsonArray;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.jobs.JobExecutor;
import crkcel.mcpForMinecraft.client.net.McpWebSocketServer;
import crkcel.mcpForMinecraft.client.util.Blocks;
import net.minecraft.client.Minecraft;
import net.minecraft.client.server.IntegratedServer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.util.ProblemReporter;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.entity.BlockEntity;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.block.state.properties.Property;
import net.minecraft.world.level.chunk.LevelChunk;
import net.minecraft.world.level.entity.EntityTypeTest;
import net.minecraft.world.level.levelgen.Heightmap;
import net.minecraft.world.level.storage.TagValueOutput;
import net.minecraft.world.phys.AABB;
import org.java_websocket.WebSocket;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/** Read-only block and heightmap queries. Prefers the integrated server for authoritative data. */
public final class WorldQueryService {
    private static final int MAX_VOLUME = 1_000_000;
    /** Rejects degenerate thin strips that span millions of chunks despite a legal volume. */
    private static final int MAX_CHUNK_SPAN = 4096;
    private static final int MAX_HEIGHTMAP_COLUMNS = 16_384;
    private static final int MAX_RETURNED = 10_000;
    private static final int MAX_COMPACT_RETURNED = 262_144;
    private static final int DEFAULT_LIMIT = 1_000;
    private static final int DEFAULT_COMPACT_LIMIT = 100_000;
    private static final int MAX_UNLOADED_REPORTED = 64;
    private static final int MAX_SUMMARY = 100;
    private static final int MAX_BE_DATA = 64;
    private static final int MAX_ENTITY_RETURNED = 500;
    private static final int DEFAULT_ENTITY_LIMIT = 100;
    private static final int MAX_NBT_CHARS = 4096;
    private static final int COORD_LIMIT = 30_000_000;
    private static final String HEIGHTMAP_CHOICES =
            "WORLD_SURFACE, OCEAN_FLOOR, MOTION_BLOCKING, MOTION_BLOCKING_NO_LEAVES";

    private final Minecraft mc;
    private final McpWebSocketServer ws;
    private final JobExecutor executor;

    public WorldQueryService(Minecraft mc, McpWebSocketServer ws, JobExecutor executor) {
        this.mc = mc;
        this.ws = ws;
        this.executor = executor;
    }

    public void handle(WebSocket connection, JsonObject message) {
        String requestId = message.has("requestId") ? message.get("requestId").getAsString() : null;
        String kind = message.has("kind") ? message.get("kind").getAsString() : "";
        if (!"blocks".equals(kind) && !"heightmap".equals(kind)
                && !"entities".equals(kind) && !"terrain".equals(kind)) {
            ws.send(connection, McpWebSocketServer.error(
                    requestId, "invalid_kind", "kind must be 'blocks', 'heightmap', 'entities' or 'terrain'"));
            return;
        }
        mc.execute(() -> {
            if ("terrain".equals(kind)) {
                handleTerrainOnClient(connection, requestId, message);
            } else {
                handleOnClient(connection, requestId, kind, message);
            }
        });
    }

    private void handleOnClient(WebSocket connection, String requestId, String kind, JsonObject message) {
        Level clientLevel = mc.level;
        if (clientLevel == null) {
            ws.send(connection, McpWebSocketServer.error(requestId, "no_world", "no world is loaded"));
            return;
        }
        try {
            QuerySpec spec = parseSpec(message, kind, clientLevel);
            QueryContext context = new QueryContext(
                    spec,
                    requestId,
                    mc.isPaused(),
                    mc.isWindowActive(),
                    isServerPaused(),
                    executor.isBusy(),
                    executor.currentJobId(),
                    executor.currentDone(),
                    executor.currentTotal());

            runOnPreferredLevel(connection, requestId, clientLevel,
                    (level, source) -> runQuery(level, context, source));
        } catch (QueryException e) {
            ws.send(connection, McpWebSocketServer.error(requestId, e.code, e.getMessage()));
        } catch (RuntimeException e) {
            ws.send(connection, McpWebSocketServer.error(requestId, "query_failed", e.getMessage()));
        }
    }

    private void handleTerrainOnClient(WebSocket connection, String requestId, JsonObject message) {
        Level clientLevel = mc.level;
        if (clientLevel == null) {
            ws.send(connection, McpWebSocketServer.error(requestId, "no_world", "no world is loaded"));
            return;
        }
        try {
            TerrainSampler.Request request = parseTerrainRequest(message);
            RequestMeta meta = new RequestMeta(
                    requestId,
                    mc.isPaused(),
                    mc.isWindowActive(),
                    isServerPaused(),
                    executor.isBusy(),
                    executor.currentJobId(),
                    executor.currentDone(),
                    executor.currentTotal());
            runOnPreferredLevel(connection, requestId, clientLevel,
                    (level, source) -> queryTerrain(level, meta, request, source));
        } catch (QueryException e) {
            ws.send(connection, McpWebSocketServer.error(requestId, e.code, e.getMessage()));
        } catch (RuntimeException e) {
            ws.send(connection, McpWebSocketServer.error(requestId, "query_failed", e.getMessage()));
        }
    }

    @FunctionalInterface
    private interface LevelQuery {
        JsonObject run(Level level, String source);
    }

    private void runOnPreferredLevel(
            WebSocket connection,
            String requestId,
            Level clientLevel,
            LevelQuery query) {
        IntegratedServer integrated = mc.getSingleplayerServer();
        ServerLevel serverLevel = integrated == null ? null : integrated.getLevel(clientLevel.dimension());
        if (serverLevel != null) {
            integrated.execute(() -> {
                try {
                    ws.send(connection, query.run(serverLevel, "server"));
                } catch (RuntimeException e) {
                    ws.send(connection, McpWebSocketServer.error(
                            requestId, "query_failed", "server query failed: " + e.getMessage()));
                }
            });
        } else {
            ws.send(connection, query.run(clientLevel, "client"));
        }
    }

    private JsonObject runQuery(Level level, QueryContext context, String source) {
        if ("heightmap".equals(context.spec.kind)) {
            return queryHeightmap(level, context, source);
        }
        if ("entities".equals(context.spec.kind)) {
            return queryEntities(level, context, source);
        }
        return queryBlocks(level, context, source);
    }

    private JsonObject queryBlocks(Level level, QueryContext context, String source) {
        QuerySpec spec = context.spec;
        int chunkX1 = spec.x1 >> 4;
        int chunkX2 = spec.x2 >> 4;
        int chunkZ1 = spec.z1 >> 4;
        int chunkZ2 = spec.z2 >> 4;

        List<JsonObject> blocks = new ArrayList<>();
        List<String> blockTable = spec.compact ? new ArrayList<>() : null;
        Map<String, Integer> blockIndices = spec.compact ? new HashMap<>() : null;
        JsonArray cells = spec.compact ? new JsonArray() : null;
        Map<String, Integer> counts = new HashMap<>();
        Map<String, Integer> stateCounts = spec.summary ? new HashMap<>() : null;
        Map<BlockState, Boolean> filterCache = new HashMap<>();
        Set<Long> loadedChunks = new LinkedHashSet<>();
        Set<Long> unloadedChunks = new LinkedHashSet<>();
        long scanned = 0;
        long matched = 0;
        int beDataIncluded = 0;
        boolean beDataSkipped = false;
        int returnedCount = 0;

        for (int cx = chunkX1; cx <= chunkX2; cx++) {
            for (int cz = chunkZ1; cz <= chunkZ2; cz++) {
                LevelChunk chunk = level.getChunkSource().getChunkNow(cx, cz);
                if (chunk == null) {
                    unloadedChunks.add(chunkKey(cx, cz));
                    continue;
                }
                loadedChunks.add(chunkKey(cx, cz));
                int startX = Math.max(spec.x1, cx << 4);
                int endX = Math.min(spec.x2, (cx << 4) + 15);
                int startZ = Math.max(spec.z1, cz << 4);
                int endZ = Math.min(spec.z2, (cz << 4) + 15);
                for (int y = spec.y1; y <= spec.y2; y++) {
                    for (int z = startZ; z <= endZ; z++) {
                        for (int x = startX; x <= endX; x++) {
                            scanned++;
                            BlockState state = chunk.getBlockState(new BlockPos(x, y, z));
                            if (spec.skipAir && state.isAir()) {
                                continue;
                            }
                            if (!matches(state, spec.filters, filterCache)) {
                                continue;
                            }
                            matched++;
                            String id = BuiltInRegistries.BLOCK.getKey(state.getBlock()).toString();
                            counts.merge(id, 1, Integer::sum);
                            if (stateCounts != null) {
                                stateCounts.merge(Blocks.stringify(state), 1, Integer::sum);
                            }
                            if (returnedCount < spec.limit) {
                                String stateText = Blocks.stringify(state);
                                if (spec.compact) {
                                    Integer index = blockIndices.get(stateText);
                                    if (index == null) {
                                        index = blockTable.size();
                                        blockTable.add(stateText);
                                        blockIndices.put(stateText, index);
                                    }
                                    JsonArray cell = new JsonArray();
                                    cell.add(x);
                                    cell.add(y);
                                    cell.add(z);
                                    cell.add(index);
                                    cells.add(cell);
                                } else {
                                    JsonObject hit = new JsonObject();
                                    hit.addProperty("x", x);
                                    hit.addProperty("y", y);
                                    hit.addProperty("z", z);
                                    hit.addProperty("block", stateText);
                                    if (spec.includeData) {
                                        BlockEntity blockEntity = level.getBlockEntity(new BlockPos(x, y, z));
                                        if (blockEntity != null) {
                                            if (beDataIncluded < MAX_BE_DATA) {
                                                try {
                                                    String nbt = blockEntity
                                                            .saveWithFullMetadata(level.registryAccess())
                                                            .toString();
                                                    if (nbt.length() > MAX_NBT_CHARS) {
                                                        nbt = nbt.substring(0, MAX_NBT_CHARS) + "…";
                                                    }
                                                    hit.addProperty("nbt", nbt);
                                                    beDataIncluded++;
                                                } catch (RuntimeException ignored) {
                                                    // best effort; the client may not have full block entity data
                                                }
                                            } else {
                                                // Over the limit: the block entity exists but its data is dropped.
                                                beDataSkipped = true;
                                            }
                                        }
                                    }
                                    blocks.add(hit);
                                }
                                returnedCount++;
                            }
                        }
                    }
                }
            }
        }

        if (!spec.compact) {
            blocks.sort(Comparator
                    .comparingInt((JsonObject o) -> o.get("y").getAsInt())
                    .thenComparingInt(o -> o.get("x").getAsInt())
                    .thenComparingInt(o -> o.get("z").getAsInt()));
        }

        JsonObject result = baseResult(level, context.meta(), source, loadedChunks.size(), unloadedChunks);
        result.addProperty("kind", "blocks");
        result.add("from", intArray(spec.x1, spec.y1, spec.z1));
        result.add("to", intArray(spec.x2, spec.y2, spec.z2));
        result.addProperty("clampedY", spec.clampedY);
        result.addProperty("scanned", scanned);
        result.addProperty("matched", matched);
        result.addProperty("returned", returnedCount);
        result.addProperty("truncated", matched > returnedCount);
        result.addProperty("includeData", spec.includeData);
        result.addProperty("dataIncluded", beDataIncluded);
        result.addProperty("dataTruncated", beDataSkipped);
        result.addProperty("compact", spec.compact);

        JsonArray blockArray = new JsonArray();
        blocks.forEach(blockArray::add);
        result.add("blocks", blockArray);
        JsonArray tableArray = new JsonArray();
        if (blockTable != null) {
            blockTable.forEach(tableArray::add);
        }
        result.add("blockTable", tableArray);
        result.add("cells", cells == null ? new JsonArray() : cells);

        List<Map.Entry<String, Integer>> summary = new ArrayList<>(counts.entrySet());
        summary.sort((a, b) -> {
            int byCount = Integer.compare(b.getValue(), a.getValue());
            return byCount != 0 ? byCount : a.getKey().compareTo(b.getKey());
        });
        JsonArray countArray = new JsonArray();
        if (spec.summary) {
            for (int i = 0; i < Math.min(MAX_SUMMARY, summary.size()); i++) {
                Map.Entry<String, Integer> entry = summary.get(i);
                JsonObject item = new JsonObject();
                item.addProperty("block", entry.getKey());
                item.addProperty("count", entry.getValue());
                countArray.add(item);
            }
        }
        result.add("counts", countArray);
        JsonArray stateArray = new JsonArray();
        if (stateCounts != null) {
            List<Map.Entry<String, Integer>> states = new ArrayList<>(stateCounts.entrySet());
            states.sort((a, b) -> {
                int byCount = Integer.compare(b.getValue(), a.getValue());
                return byCount != 0 ? byCount : a.getKey().compareTo(b.getKey());
            });
            for (int i = 0; i < Math.min(MAX_SUMMARY, states.size()); i++) {
                Map.Entry<String, Integer> entry = states.get(i);
                JsonObject item = new JsonObject();
                item.addProperty("block", entry.getKey());
                item.addProperty("count", entry.getValue());
                stateArray.add(item);
            }
        }
        result.add("states", stateArray);
        result.addProperty("distinct", counts.size());

        String warning = buildWarning(loadedChunks.size(), unloadedChunks.size(), context.jobActive);
        if (warning != null) {
            result.addProperty("warning", warning);
        }
        return result;
    }

    private JsonObject queryEntities(Level level, QueryContext context, String source) {
        QuerySpec spec = context.spec;
        Set<Long> loadedChunks = new LinkedHashSet<>();
        Set<Long> unloadedChunks = new LinkedHashSet<>();
        for (int cx = spec.x1 >> 4; cx <= spec.x2 >> 4; cx++) {
            for (int cz = spec.z1 >> 4; cz <= spec.z2 >> 4; cz++) {
                if (level.getChunkSource().getChunkNow(cx, cz) == null) {
                    unloadedChunks.add(chunkKey(cx, cz));
                } else {
                    loadedChunks.add(chunkKey(cx, cz));
                }
            }
        }

        AABB area = new AABB(
                spec.x1, spec.y1, spec.z1,
                spec.x2 + 1.0, spec.y2 + 1.0, spec.z2 + 1.0);
        List<Entity> matched = new ArrayList<>();
        for (Entity entity : level.getEntities(EntityTypeTest.forClass(Entity.class), area, Entity::isAlive)) {
            String typeId = BuiltInRegistries.ENTITY_TYPE.getKey(entity.getType()).toString();
            if (spec.entityType == null || spec.entityType.equals(typeId)) {
                matched.add(entity);
            }
        }
        matched.sort(Comparator
                .comparing((Entity entity) -> BuiltInRegistries.ENTITY_TYPE.getKey(entity.getType()).toString())
                .thenComparingDouble(Entity::getY)
                .thenComparingDouble(Entity::getX)
                .thenComparingDouble(Entity::getZ));

        int returned = Math.min(matched.size(), spec.limit);
        JsonArray entities = new JsonArray();
        Map<String, Integer> counts = new HashMap<>();
        for (int i = 0; i < matched.size(); i++) {
            Entity entity = matched.get(i);
            String typeId = BuiltInRegistries.ENTITY_TYPE.getKey(entity.getType()).toString();
            counts.merge(typeId, 1, Integer::sum);
            if (i >= returned) {
                continue;
            }
            JsonObject hit = new JsonObject();
            hit.addProperty("type", typeId);
            hit.addProperty("uuid", entity.getUUID().toString());
            hit.addProperty("x", round(entity.getX()));
            hit.addProperty("y", round(entity.getY()));
            hit.addProperty("z", round(entity.getZ()));
            hit.addProperty("yaw", round(entity.getYRot()));
            hit.addProperty("pitch", round(entity.getXRot()));
            if (spec.includeNbt) {
                try {
                    TagValueOutput output = TagValueOutput.createWithContext(
                            ProblemReporter.DISCARDING,
                            level.registryAccess());
                    entity.saveWithoutId(output);
                    String nbt = output.buildResult().toString();
                    if (nbt.length() > MAX_NBT_CHARS) {
                        nbt = nbt.substring(0, MAX_NBT_CHARS) + "…";
                    }
                    hit.addProperty("nbt", nbt);
                } catch (RuntimeException ignored) {
                    // best effort
                }
            }
            entities.add(hit);
        }

        JsonObject result = baseResult(level, context.meta(), source, loadedChunks.size(), unloadedChunks);
        result.addProperty("kind", "entities");
        result.add("from", intArray(spec.x1, spec.y1, spec.z1));
        result.add("to", intArray(spec.x2, spec.y2, spec.z2));
        result.addProperty("clampedY", spec.clampedY);
        result.addProperty("limit", spec.limit);
        result.addProperty("matched", matched.size());
        result.addProperty("returned", returned);
        result.addProperty("truncated", matched.size() > returned);
        result.addProperty("includeNbt", spec.includeNbt);
        if (spec.entityType == null) {
            result.add("entityType", JsonNull.INSTANCE);
        } else {
            result.addProperty("entityType", spec.entityType);
        }
        result.add("entities", entities);
        List<Map.Entry<String, Integer>> summary = new ArrayList<>(counts.entrySet());
        summary.sort((a, b) -> {
            int byCount = Integer.compare(b.getValue(), a.getValue());
            return byCount != 0 ? byCount : a.getKey().compareTo(b.getKey());
        });
        JsonArray countArray = new JsonArray();
        for (int i = 0; i < Math.min(MAX_SUMMARY, summary.size()); i++) {
            JsonObject item = new JsonObject();
            item.addProperty("type", summary.get(i).getKey());
            item.addProperty("count", summary.get(i).getValue());
            countArray.add(item);
        }
        result.add("counts", countArray);

        String warning = buildWarning(loadedChunks.size(), unloadedChunks.size(), context.jobActive);
        if (warning != null) {
            result.addProperty("warning", warning);
        }
        return result;
    }

    private static double round(double value) {
        return Math.round(value * 1000.0) / 1000.0;
    }

    private JsonObject queryHeightmap(Level level, QueryContext context, String source) {
        QuerySpec spec = context.spec;
        int width = spec.x2 - spec.x1 + 1;
        int depth = spec.z2 - spec.z1 + 1;
        JsonArray ys = new JsonArray();
        JsonArray topBlocks = spec.includeTopBlock ? new JsonArray() : null;
        Set<Long> loadedChunks = new LinkedHashSet<>();
        Set<Long> unloadedChunks = new LinkedHashSet<>();
        Integer minTop = null;
        Integer maxTop = null;

        for (int z = spec.z1; z <= spec.z2; z++) {
            for (int x = spec.x1; x <= spec.x2; x++) {
                int cx = x >> 4;
                int cz = z >> 4;
                LevelChunk chunk = level.getChunkSource().getChunkNow(cx, cz);
                if (chunk == null) {
                    unloadedChunks.add(chunkKey(cx, cz));
                    ys.add(JsonNull.INSTANCE);
                    if (topBlocks != null) {
                        topBlocks.add(JsonNull.INSTANCE);
                    }
                    continue;
                }
                loadedChunks.add(chunkKey(cx, cz));
                int firstAirY = level.getHeight(spec.heightmap, x, z);
                int topY = Math.max(level.getMinY(), firstAirY - 1);
                ys.add(topY);
                minTop = minTop == null ? topY : Math.min(minTop, topY);
                maxTop = maxTop == null ? topY : Math.max(maxTop, topY);
                if (topBlocks != null) {
                    topBlocks.add(Blocks.stringify(chunk.getBlockState(new BlockPos(x, topY, z))));
                }
            }
        }

        JsonObject result = baseResult(level, context.meta(), source, loadedChunks.size(), unloadedChunks);
        result.addProperty("kind", "heightmap");
        result.addProperty("heightmap", spec.heightmap.getSerializedName());
        result.add("from", intArray(spec.x1, spec.z1));
        result.add("to", intArray(spec.x2, spec.z2));
        result.addProperty("width", width);
        result.addProperty("depth", depth);
        if (minTop == null) {
            result.add("minTopY", JsonNull.INSTANCE);
            result.add("maxTopY", JsonNull.INSTANCE);
        } else {
            result.addProperty("minTopY", minTop);
            result.addProperty("maxTopY", maxTop);
        }
        result.add("ys", ys);
        if (topBlocks != null) {
            result.add("blocks", topBlocks);
        }
        String warning = buildWarning(loadedChunks.size(), unloadedChunks.size(), context.jobActive);
        if (warning != null) {
            result.addProperty("warning", warning);
        }
        return result;
    }

    private JsonObject queryTerrain(
            Level level,
            RequestMeta meta,
            TerrainSampler.Request request,
            String source) {
        TerrainSampler.Result scan = TerrainSampler.sample(level, request);
        JsonObject result = baseResult(level, meta, source, scan.loadedChunks().size(), scan.unloadedChunks());
        result.addProperty("kind", "terrain");
        result.add("from", intArray(request.x1(), request.z1()));
        result.add("to", intArray(request.x2(), request.z2()));
        result.addProperty("step", scan.step());
        result.addProperty("width", scan.width());
        result.addProperty("depth", scan.depth());
        result.add("sampledTo", intArray(scan.sampledToX(), scan.sampledToZ()));
        result.addProperty("requestedColumns",
                (long) (request.x2() - request.x1() + 1) * (request.z2() - request.z1() + 1));
        result.addProperty("samples", (long) scan.width() * scan.depth());
        result.addProperty("maxSamples", request.maxSamples());
        result.addProperty("maxScanDepth", request.maxScanDepth());
        result.addProperty("includeBiome", request.includeBiome());
        result.addProperty("loadedSamples", scan.loadedSamples());
        result.addProperty("unloadedSamples", scan.unloadedSamples());
        result.addProperty("emptyColumns", scan.emptyColumns());
        result.addProperty("noGroundColumns", scan.noGroundColumns());
        result.addProperty("scanned", scan.scannedBlocks());
        result.add("groundY", nullableIntArray(scan.groundY(), TerrainSampler.NO_VALUE));
        result.add("topY", nullableIntArray(scan.topY(), TerrainSampler.NO_VALUE));
        result.add("waterDepth", nullableIntArray(scan.waterDepth(), TerrainSampler.NO_VALUE));
        result.add("surface", nullableIntArray(scan.surfaceIndex(), -1));
        result.add("blockTable", stringArray(scan.blockTable()));
        if (request.includeBiome()) {
            result.add("biomeIdx", nullableIntArray(scan.biomeIndex(), -1));
            result.add("biomeTable", stringArray(scan.biomeTable()));
        }
        String warning = buildWarning(scan.loadedChunks().size(), scan.unloadedChunks().size(), meta.jobActive());
        if (warning != null) {
            result.addProperty("warning", warning);
        }
        return result;
    }

    private JsonObject baseResult(
            Level level,
            RequestMeta context,
            String source,
            int loadedChunks,
            Set<Long> unloadedChunks) {
        JsonObject result = new JsonObject();
        result.addProperty("type", "worldQueryResult");
        if (context.requestId() != null) {
            result.addProperty("requestId", context.requestId());
        }
        result.addProperty("dimension", level.dimension().identifier().toString());
        result.addProperty("source", source);
        result.addProperty("authoritative", "server".equals(source));
        result.addProperty("paused", context.paused());
        result.addProperty("windowActive", context.windowActive());
        result.addProperty("serverPaused", context.serverPaused());
        result.addProperty("jobActive", context.jobActive());
        if (context.jobId() == null) {
            result.add("jobId", JsonNull.INSTANCE);
        } else {
            result.addProperty("jobId", context.jobId());
        }
        result.addProperty("jobDone", context.jobDone());
        result.addProperty("jobTotal", context.jobTotal());
        result.addProperty("minY", level.getMinY());
        result.addProperty("maxY", level.getMaxY());
        result.addProperty("loadedChunks", loadedChunks);
        result.addProperty("unloadedChunks", unloadedChunks.size());
        JsonArray unloaded = new JsonArray();
        int reported = 0;
        for (long key : unloadedChunks) {
            if (reported++ >= MAX_UNLOADED_REPORTED) {
                break;
            }
            JsonObject chunk = new JsonObject();
            chunk.addProperty("x", (int) (key >> 32));
            chunk.addProperty("z", (int) key);
            unloaded.add(chunk);
        }
        result.add("unloaded", unloaded);
        return result;
    }

    private static String buildWarning(int loadedChunks, int unloadedChunks, boolean jobActive) {
        List<String> parts = new ArrayList<>();
        if (unloadedChunks > 0) {
            parts.add("Some chunks are not loaded; only loaded chunks were queried.");
        }
        if (loadedChunks == 0) {
            parts.add("No queried chunks are loaded.");
        }
        if (jobActive) {
            parts.add("A build job is running; the result may include a partial build.");
        }
        return parts.isEmpty() ? null : String.join(" ", parts);
    }

    private static void validateChunkSpan(int x1, int x2, int z1, int z2) {
        long spanX = ((long) (x2 >> 4)) - (x1 >> 4) + 1;
        long spanZ = ((long) (z2 >> 4)) - (z1 >> 4) + 1;
        if (spanX > MAX_CHUNK_SPAN || spanZ > MAX_CHUNK_SPAN) {
            throw new QueryException("span_too_large",
                    "query spans " + spanX + "x" + spanZ + " chunks; an axis may span at most "
                            + MAX_CHUNK_SPAN + " chunks (narrow the region or split the query)");
        }
    }

    private static long chunkKey(int cx, int cz) {
        return ((long) cx << 32) | (cz & 0xFFFFFFFFL);
    }

    private static JsonArray intArray(int... values) {
        JsonArray array = new JsonArray();
        for (int value : values) {
            array.add(value);
        }
        return array;
    }

    private static JsonArray nullableIntArray(int[] values, int sentinel) {
        JsonArray array = new JsonArray();
        for (int value : values) {
            if (value == sentinel) {
                array.add(JsonNull.INSTANCE);
            } else {
                array.add(value);
            }
        }
        return array;
    }

    private static JsonArray stringArray(List<String> values) {
        JsonArray array = new JsonArray();
        values.forEach(array::add);
        return array;
    }

    private static boolean matches(
            BlockState state,
            List<BlockMatcher> filters,
            Map<BlockState, Boolean> cache) {
        if (filters.isEmpty()) {
            return true;
        }
        Boolean cached = cache.get(state);
        if (cached != null) {
            return cached;
        }
        boolean result = false;
        for (BlockMatcher filter : filters) {
            if (filter.matches(state)) {
                result = true;
                break;
            }
        }
        cache.put(state, result);
        return result;
    }

    @SuppressWarnings({"rawtypes", "unchecked"})
    private static String propertyValue(BlockState state, String name) {
        for (var property : state.getProperties()) {
            if (property.getName().equals(name)) {
                Comparable value = state.getValue((Property) property);
                return ((Property) property).getName(value);
            }
        }
        return null;
    }

    private static TerrainSampler.Request parseTerrainRequest(JsonObject message) {
        int[] from = readInts(message, "from", 2);
        int[] to = readInts(message, "to", 2);
        validateXZ(from[0]);
        validateXZ(from[1]);
        validateXZ(to[0]);
        validateXZ(to[1]);
        int x1 = Math.min(from[0], to[0]);
        int x2 = Math.max(from[0], to[0]);
        int z1 = Math.min(from[1], to[1]);
        int z2 = Math.max(from[1], to[1]);
        long area = (long) (x2 - x1 + 1) * (z2 - z1 + 1);
        if (area > TerrainSampler.MAX_AREA) {
            throw new QueryException("area_too_large",
                    "terrain area is " + area + " columns; maximum is " + TerrainSampler.MAX_AREA);
        }
        int maxSamples = message.has("maxSamples")
                ? Math.clamp(message.get("maxSamples").getAsInt(), 64, TerrainSampler.MAX_SAMPLES)
                : TerrainSampler.DEFAULT_SAMPLES;
        int step = message.has("step")
                ? Math.clamp(message.get("step").getAsInt(), 1, TerrainSampler.MAX_STEP)
                : 0;
        boolean includeBiome = !message.has("includeBiome") || message.get("includeBiome").getAsBoolean();
        int maxScanDepth = message.has("maxScanDepth")
                ? Math.clamp(message.get("maxScanDepth").getAsInt(), 16, 256)
                : TerrainSampler.DEFAULT_SCAN_DEPTH;
        TerrainSampler.Request request = new TerrainSampler.Request(
                x1, z1, x2, z2, step, maxSamples, includeBiome, maxScanDepth);
        try {
            TerrainSampler.plan(request);
        } catch (IllegalArgumentException e) {
            throw new QueryException("too_many_samples", e.getMessage());
        }
        return request;
    }

    private static QuerySpec parseSpec(JsonObject message, String kind, Level level) {
        if ("heightmap".equals(kind)) {
            int[] from = readInts(message, "from", 2);
            int[] to = readInts(message, "to", 2);
            validateXZ(from[0]);
            validateXZ(to[0]);
            validateXZ(from[1]);
            validateXZ(to[1]);
            int x1 = Math.min(from[0], to[0]);
            int x2 = Math.max(from[0], to[0]);
            int z1 = Math.min(from[1], to[1]);
            int z2 = Math.max(from[1], to[1]);
            long columns = (long) (x2 - x1 + 1) * (z2 - z1 + 1);
            if (columns > MAX_HEIGHTMAP_COLUMNS) {
                throw new QueryException("area_too_large",
                        "heightmap area is " + columns + " columns; maximum is " + MAX_HEIGHTMAP_COLUMNS);
            }
            Heightmap.Types type = parseHeightmap(message);
            boolean includeTopBlock = !message.has("includeTopBlock") || message.get("includeTopBlock").getAsBoolean();
            return new QuerySpec(
                    kind, x1, level.getMinY(), z1, x2, level.getMaxY(), z2, false,
                    List.of(), true, 0, false, type, includeTopBlock, false, null, false, false);
        }

        if ("entities".equals(kind)) {
            int[] from = readInts(message, "from", 3);
            int[] to = readInts(message, "to", 3);
            validateXZ(from[0]);
            validateXZ(from[2]);
            validateXZ(to[0]);
            validateXZ(to[2]);
            int x1 = Math.min(from[0], to[0]);
            int x2 = Math.max(from[0], to[0]);
            int z1 = Math.min(from[2], to[2]);
            int z2 = Math.max(from[2], to[2]);
            int minY = level.getMinY();
            int maxY = level.getMaxY();
            int rawY1 = Math.min(from[1], to[1]);
            int rawY2 = Math.max(from[1], to[1]);
            if (rawY2 < minY || rawY1 > maxY) {
                throw new QueryException("outside_height",
                        "Y range " + rawY1 + ".." + rawY2 + " does not intersect world height " + minY + ".." + maxY);
            }
            int y1 = Math.max(rawY1, minY);
            int y2 = Math.min(rawY2, maxY);
            boolean clampedY = y1 != rawY1 || y2 != rawY2;
            long volume = (long) (x2 - x1 + 1) * (y2 - y1 + 1) * (z2 - z1 + 1);
            if (volume > MAX_VOLUME) {
                throw new QueryException("volume_too_large",
                        "entity query volume is " + volume + " blocks; maximum is " + MAX_VOLUME);
            }
            validateChunkSpan(x1, x2, z1, z2);
            int limit = DEFAULT_ENTITY_LIMIT;
            if (message.has("limit")) {
                limit = Math.clamp(message.get("limit").getAsInt(), 1, MAX_ENTITY_RETURNED);
            }
            String entityType = null;
            if (message.has("entityType") && !message.get("entityType").isJsonNull()) {
                entityType = message.get("entityType").getAsString().trim().toLowerCase(Locale.ROOT);
                if (entityType.isEmpty()) {
                    entityType = null;
                } else if (entityType.indexOf(':') < 0) {
                    entityType = "minecraft:" + entityType;
                }
            }
            boolean includeNbt = message.has("includeNbt") && message.get("includeNbt").getAsBoolean();
            return new QuerySpec(
                    kind, x1, y1, z1, x2, y2, z2, clampedY,
                    List.of(), true, limit, false,
                    Heightmap.Types.WORLD_SURFACE, false, false, entityType, includeNbt, false);
        }

        int[] from = readInts(message, "from", 3);
        int[] to = readInts(message, "to", 3);
        validateXZ(from[0]);
        validateXZ(from[2]);
        validateXZ(to[0]);
        validateXZ(to[2]);
        int x1 = Math.min(from[0], to[0]);
        int x2 = Math.max(from[0], to[0]);
        int z1 = Math.min(from[2], to[2]);
        int z2 = Math.max(from[2], to[2]);
        int rawY1 = Math.min(from[1], to[1]);
        int rawY2 = Math.max(from[1], to[1]);
        int minY = level.getMinY();
        int maxY = level.getMaxY();
        if (rawY2 < minY || rawY1 > maxY) {
            throw new QueryException("outside_height",
                    "Y range " + rawY1 + ".." + rawY2 + " does not intersect world height " + minY + ".." + maxY);
        }
        int y1 = Math.max(rawY1, minY);
        int y2 = Math.min(rawY2, maxY);
        boolean clampedY = y1 != rawY1 || y2 != rawY2;

        long volume = (long) (x2 - x1 + 1) * (y2 - y1 + 1) * (z2 - z1 + 1);
        if (volume > MAX_VOLUME) {
            throw new QueryException("volume_too_large",
                    "query volume is " + volume + " blocks; maximum is " + MAX_VOLUME);
        }
        validateChunkSpan(x1, x2, z1, z2);

        int limit = DEFAULT_LIMIT;
        boolean skipAir = !message.has("skipAir") || message.get("skipAir").getAsBoolean();
        boolean summary = message.has("summary") && message.get("summary").getAsBoolean();
        boolean compact = message.has("compact") && message.get("compact").getAsBoolean();
        boolean includeData = !compact && message.has("includeData") && message.get("includeData").getAsBoolean();
        if (message.has("limit")) {
            int max = compact ? MAX_COMPACT_RETURNED : MAX_RETURNED;
            limit = Math.clamp(message.get("limit").getAsInt(), 1, max);
        } else if (compact) {
            limit = DEFAULT_COMPACT_LIMIT;
        }
        List<BlockMatcher> filters = parseFilters(message);
        return new QuerySpec(
                kind, x1, y1, z1, x2, y2, z2, clampedY,
                filters, skipAir, limit, summary, Heightmap.Types.WORLD_SURFACE, false,
                includeData, null, false, compact);
    }

    private static List<BlockMatcher> parseFilters(JsonObject message) {
        List<BlockMatcher> filters = new ArrayList<>();
        if (!message.has("filter") || message.get("filter").isJsonNull()) {
            return filters;
        }
        JsonArray values;
        if (message.get("filter").isJsonArray()) {
            values = message.getAsJsonArray("filter");
        } else {
            values = new JsonArray();
            values.add(message.get("filter").getAsString());
        }
        for (int i = 0; i < values.size(); i++) {
            String raw = values.get(i).getAsString().trim();
            if (raw.isEmpty()) {
                continue;
            }
            Map<String, String> props = new HashMap<>();
            int bracket = raw.indexOf('[');
            if (bracket >= 0) {
                if (!raw.endsWith("]")) {
                    throw new QueryException("invalid_filter", "invalid state filter: " + raw);
                }
                String body = raw.substring(bracket + 1, raw.length() - 1);
                raw = raw.substring(0, bracket);
                if (!body.isBlank()) {
                    for (String pair : body.split(",")) {
                        int eq = pair.indexOf('=');
                        if (eq <= 0) {
                            throw new QueryException("invalid_filter", "invalid state filter property: " + pair);
                        }
                        String key = pair.substring(0, eq).trim();
                        String value = pair.substring(eq + 1).trim();
                        if (key.isEmpty() || value.isEmpty()) {
                            throw new QueryException("invalid_filter", "invalid state filter property: " + pair);
                        }
                        props.put(key, value);
                    }
                }
            }
            if (raw.indexOf(':') < 0) {
                raw = "minecraft:" + raw;
            }
            boolean wildcard = raw.endsWith("*");
            if (wildcard) {
                raw = raw.substring(0, raw.length() - 1);
            }
            filters.add(new BlockMatcher(raw, wildcard, Map.copyOf(props)));
        }
        return filters;
    }

    private static Heightmap.Types parseHeightmap(JsonObject message) {
        String raw = message.has("heightmap")
                ? message.get("heightmap").getAsString().trim().toUpperCase(Locale.ROOT)
                : "WORLD_SURFACE";
        return switch (raw) {
            case "WORLD_SURFACE" -> Heightmap.Types.WORLD_SURFACE;
            case "OCEAN_FLOOR" -> Heightmap.Types.OCEAN_FLOOR;
            case "MOTION_BLOCKING" -> Heightmap.Types.MOTION_BLOCKING;
            case "MOTION_BLOCKING_NO_LEAVES" -> Heightmap.Types.MOTION_BLOCKING_NO_LEAVES;
            default -> throw new QueryException("invalid_heightmap", "heightmap must be one of: " + HEIGHTMAP_CHOICES);
        };
    }

    private static int[] readInts(JsonObject message, String key, int expected) {
        if (!message.has(key) || !message.get(key).isJsonArray()) {
            throw new QueryException("invalid_region", "'" + key + "' must be an array of " + expected + " integers");
        }
        JsonArray array = message.getAsJsonArray(key);
        if (array.size() != expected) {
            throw new QueryException("invalid_region", "'" + key + "' must contain exactly " + expected + " integers");
        }
        int[] values = new int[expected];
        for (int i = 0; i < expected; i++) {
            values[i] = array.get(i).getAsInt();
        }
        return values;
    }

    private static void validateXZ(int value) {
        if (Math.abs(value) > COORD_LIMIT) {
            throw new QueryException("invalid_region", "X/Z coordinates must be within ±" + COORD_LIMIT);
        }
    }

    private boolean isServerPaused() {
        return mc.getSingleplayerServer() != null && mc.getSingleplayerServer().isPaused();
    }

    private record BlockMatcher(String prefix, boolean wildcard, Map<String, String> props) {
        boolean matches(BlockState state) {
            String id = BuiltInRegistries.BLOCK.getKey(state.getBlock()).toString();
            if (wildcard ? !id.startsWith(prefix) : !id.equals(prefix)) {
                return false;
            }
            if (props.isEmpty()) {
                return true;
            }
            for (Map.Entry<String, String> entry : props.entrySet()) {
                String actual = propertyValue(state, entry.getKey());
                if (actual == null) {
                    return false;
                }
                String expected = entry.getValue();
                if (expected.endsWith("*")) {
                    if (!actual.startsWith(expected.substring(0, expected.length() - 1))) {
                        return false;
                    }
                } else if (!actual.equals(expected)) {
                    return false;
                }
            }
            return true;
        }
    }

    private record QuerySpec(
            String kind,
            int x1,
            int y1,
            int z1,
            int x2,
            int y2,
            int z2,
            boolean clampedY,
            List<BlockMatcher> filters,
            boolean skipAir,
            int limit,
            boolean summary,
            Heightmap.Types heightmap,
            boolean includeTopBlock,
            boolean includeData,
            String entityType,
            boolean includeNbt,
            boolean compact) {
    }

    private record RequestMeta(
            String requestId,
            boolean paused,
            boolean windowActive,
            boolean serverPaused,
            boolean jobActive,
            String jobId,
            int jobDone,
            int jobTotal) {
    }

    private record QueryContext(
            QuerySpec spec,
            String requestId,
            boolean paused,
            boolean windowActive,
            boolean serverPaused,
            boolean jobActive,
            String jobId,
            int jobDone,
            int jobTotal) {
        RequestMeta meta() {
            return new RequestMeta(
                    requestId, paused, windowActive, serverPaused, jobActive, jobId, jobDone, jobTotal);
        }
    }

    private static final class QueryException extends RuntimeException {
        final String code;

        QueryException(String code, String message) {
            super(message);
            this.code = code;
        }
    }
}
