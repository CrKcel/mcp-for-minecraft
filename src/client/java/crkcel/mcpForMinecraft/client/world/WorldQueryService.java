package crkcel.mcpForMinecraft.client.world;

import com.google.gson.JsonArray;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.jobs.JobStatus;
import crkcel.mcpForMinecraft.client.net.McpWebSocketServer;
import crkcel.mcpForMinecraft.client.net.Responses;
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
import crkcel.mcpForMinecraft.client.util.ClientState;
import crkcel.mcpForMinecraft.client.util.Format;

/** Read-only block and heightmap queries. Prefers the integrated server for authoritative data. */
public final class WorldQueryService {
    private static final int MAX_UNLOADED_REPORTED = 64;
    private static final int MAX_SUMMARY = 100;
    private static final int MAX_BE_DATA = 64;
    private static final int MAX_BE_LIST = 4096;
    private static final int MAX_NBT_CHARS = 4096;

    private final Minecraft mc;
    private final McpWebSocketServer ws;
    private final JobStatus executor;

    public WorldQueryService(Minecraft mc, McpWebSocketServer ws, JobStatus executor) {
        this.mc = mc;
        this.ws = ws;
        this.executor = executor;
    }

    public void handle(WebSocket connection, JsonObject message) {
        String requestId = message.has("requestId") ? message.get("requestId").getAsString() : null;
        String kind = message.has("kind") ? message.get("kind").getAsString() : "";
        if (!"blocks".equals(kind) && !"heightmap".equals(kind)
                && !"entities".equals(kind) && !"terrain".equals(kind)
                && !"space".equals(kind)) {
            ws.send(connection, Responses.error(
                    requestId, "invalid_kind", "kind must be 'blocks', 'heightmap', 'entities', 'terrain' or 'space'"));
            return;
        }
        mc.execute(() -> {
            if ("terrain".equals(kind)) {
                handleTerrainOnClient(connection, requestId, message);
            } else if ("space".equals(kind)) {
                handleSpaceOnClient(connection, requestId, message);
            } else {
                handleOnClient(connection, requestId, kind, message);
            }
        });
    }

    private void handleOnClient(WebSocket connection, String requestId, String kind, JsonObject message) {
        Level clientLevel = mc.level;
        if (clientLevel == null) {
            ws.send(connection, Responses.error(requestId, "no_world", "no world is loaded"));
            return;
        }
        try {
            QueryRequests.QuerySpec spec = QueryRequests.parseSpec(message, kind, clientLevel);
            QueryContext context = new QueryContext(
                    spec,
                    requestId,
                    executor.isBusy(),
                    executor.currentJobId(),
                    executor.currentDone(),
                    executor.currentTotal());

            runOnPreferredLevel(connection, requestId, clientLevel,
                    (level, source) -> runQuery(level, context, source));
        } catch (QueryRequests.QueryException e) {
            ws.send(connection, Responses.error(requestId, e.code, e.getMessage()));
        } catch (RuntimeException e) {
            ws.send(connection, Responses.error(requestId, "query_failed", e.getMessage()));
        }
    }

    private void handleTerrainOnClient(WebSocket connection, String requestId, JsonObject message) {
        Level clientLevel = mc.level;
        if (clientLevel == null) {
            ws.send(connection, Responses.error(requestId, "no_world", "no world is loaded"));
            return;
        }
        try {
            TerrainSampler.Request request = QueryRequests.parseTerrainRequest(message);
            RequestMeta meta = new RequestMeta(
                    requestId,
                    executor.isBusy(),
                    executor.currentJobId(),
                    executor.currentDone(),
                    executor.currentTotal());
            runOnPreferredLevel(connection, requestId, clientLevel,
                    (level, source) -> queryTerrain(level, meta, request, source));
        } catch (QueryRequests.QueryException e) {
            ws.send(connection, Responses.error(requestId, e.code, e.getMessage()));
        } catch (RuntimeException e) {
            ws.send(connection, Responses.error(requestId, "query_failed", e.getMessage()));
        }
    }

    private void handleSpaceOnClient(WebSocket connection, String requestId, JsonObject message) {
        Level clientLevel = mc.level;
        if (clientLevel == null || mc.player == null) {
            ws.send(connection, Responses.error(requestId, "no_world", "no world is loaded"));
            return;
        }
        try {
            String mode = message.has("mode") ? message.get("mode").getAsString().trim().toLowerCase(Locale.ROOT) : "radar";
            if (!"radar".equals(mode) && !"cavities".equals(mode)) {
                ws.send(connection, Responses.error(requestId, "invalid_mode", "space mode must be 'radar' or 'cavities'"));
                return;
            }
            BlockPos playerPos = mc.player.blockPosition();
            RequestMeta meta = new RequestMeta(
                    requestId,
                    executor.isBusy(),
                    executor.currentJobId(),
                    executor.currentDone(),
                    executor.currentTotal());
            if ("radar".equals(mode)) {
                SpaceAnalyzer.RadarRequest req = QueryRequests.parseRadarRequest(
                        message, playerPos.getX(), playerPos.getY(), playerPos.getZ(), clientLevel);
                runOnPreferredLevel(connection, requestId, clientLevel,
                        (level, source) -> querySpaceRadar(level, meta, req, source));
            } else {
                SpaceAnalyzer.CavitiesRequest req = QueryRequests.parseCavitiesRequest(
                        message, playerPos.getX(), playerPos.getY(), playerPos.getZ(), clientLevel);
                runOnPreferredLevel(connection, requestId, clientLevel,
                        (level, source) -> querySpaceCavities(level, meta, req, source));
            }
        } catch (QueryRequests.QueryException e) {
            ws.send(connection, Responses.error(requestId, e.code, e.getMessage()));
        } catch (RuntimeException e) {
            ws.send(connection, Responses.error(requestId, "query_failed", e.getMessage()));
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
                    ws.send(connection, Responses.error(
                            requestId, "query_failed", "server query failed: " + e.getMessage()));
                }
            });
        } else {
            ws.send(connection, query.run(clientLevel, "client"));
        }
    }

    private JsonObject runQuery(Level level, QueryContext context, String source) {
        if ("heightmap".equals(context.spec.kind())) {
            return queryHeightmap(level, context, source);
        }
        if ("entities".equals(context.spec.kind())) {
            return queryEntities(level, context, source);
        }
        return queryBlocks(level, context, source);
    }

    private JsonObject queryBlocks(Level level, QueryContext context, String source) {
        QueryRequests.QuerySpec spec = context.spec;
        int chunkX1 = spec.x1() >> 4;
        int chunkX2 = spec.x2() >> 4;
        int chunkZ1 = spec.z1() >> 4;
        int chunkZ2 = spec.z2() >> 4;

        List<JsonObject> blocks = new ArrayList<>();
        List<String> blockTable = spec.compact() ? new ArrayList<>() : null;
        Map<String, Integer> blockIndices = spec.compact() ? new HashMap<>() : null;
        JsonArray cells = spec.compact() ? new JsonArray() : null;
        Map<String, Integer> counts = new HashMap<>();
        Map<String, Integer> stateCounts = spec.summary() ? new HashMap<>() : null;
        Map<BlockState, Boolean> filterCache = new HashMap<>();
        Set<Long> loadedChunks = new LinkedHashSet<>();
        Set<Long> unloadedChunks = new LinkedHashSet<>();
        long scanned = 0;
        long matched = 0;
        int beDataIncluded = 0;
        boolean beDataSkipped = false;
        JsonArray blockEntities = spec.includeBlockEntities() ? new JsonArray() : null;
        boolean blockEntitiesTruncated = false;
        int returnedCount = 0;

        // Iterate y -> z -> x (with chunk caching) so truncation preserves complete horizontal layers
        // instead of fragmenting results across chunk boundaries.
        BlockPos.MutableBlockPos pos = new BlockPos.MutableBlockPos();
        LevelChunk cachedChunk = null;
        int cachedCx = Integer.MIN_VALUE;
        int cachedCz = Integer.MIN_VALUE;

        for (int y = spec.y1(); y <= spec.y2(); y++) {
            for (int z = spec.z1(); z <= spec.z2(); z++) {
                int cz = z >> 4;
                for (int x = spec.x1(); x <= spec.x2(); x++) {
                    int cx = x >> 4;
                    if (cachedChunk == null || cx != cachedCx || cz != cachedCz) {
                        cachedCx = cx;
                        cachedCz = cz;
                        cachedChunk = level.getChunkSource().getChunkNow(cx, cz);
                        if (cachedChunk == null) {
                            unloadedChunks.add(Format.chunkKey(cx, cz));
                        } else {
                            loadedChunks.add(Format.chunkKey(cx, cz));
                        }
                    }
                    if (cachedChunk == null) {
                        continue;
                    }
                    scanned++;
                    BlockState state = cachedChunk.getBlockState(pos.set(x, y, z));
                    if (spec.skipAir() && state.isAir()) {
                        continue;
                    }
                    if (!matches(state, spec.filters(), filterCache)) {
                        continue;
                    }
                    matched++;
                    String id = BuiltInRegistries.BLOCK.getKey(state.getBlock()).toString();
                    counts.merge(id, 1, Integer::sum);
                    if (blockEntities != null && state.hasBlockEntity()) {
                        if (blockEntities.size() < MAX_BE_LIST) {
                            JsonArray be = new JsonArray();
                            be.add(x);
                            be.add(y);
                            be.add(z);
                            be.add(id);
                            blockEntities.add(be);
                        } else {
                            blockEntitiesTruncated = true;
                        }
                    }
                    if (stateCounts != null) {
                        stateCounts.merge(Blocks.stringify(state), 1, Integer::sum);
                    }
                    if (returnedCount < spec.limit()) {
                        String stateText = Blocks.stringify(state);
                        if (spec.compact()) {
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
                            if (spec.includeData()) {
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

        if (!spec.compact()) {
            blocks.sort(Comparator
                    .comparingInt((JsonObject o) -> o.get("y").getAsInt())
                    .thenComparingInt(o -> o.get("x").getAsInt())
                    .thenComparingInt(o -> o.get("z").getAsInt()));
        }

        JsonObject result = baseResult(level, context.meta(), source, loadedChunks.size(), unloadedChunks);
        result.addProperty("kind", "blocks");
        result.add("from", intArray(spec.x1(), spec.y1(), spec.z1()));
        result.add("to", intArray(spec.x2(), spec.y2(), spec.z2()));
        result.addProperty("clampedY", spec.clampedY());
        result.addProperty("scanned", scanned);
        result.addProperty("matched", matched);
        result.addProperty("returned", returnedCount);
        result.addProperty("truncated", matched > returnedCount);
        result.addProperty("includeData", spec.includeData());
        result.addProperty("dataIncluded", beDataIncluded);
        result.addProperty("dataTruncated", beDataSkipped);
        result.addProperty("compact", spec.compact());

        JsonArray blockArray = new JsonArray();
        blocks.forEach(blockArray::add);
        result.add("blocks", blockArray);
        JsonArray tableArray = new JsonArray();
        if (blockTable != null) {
            blockTable.forEach(tableArray::add);
        }
        result.add("blockTable", tableArray);
        result.add("cells", cells == null ? new JsonArray() : cells);
        if (blockEntities != null) {
            result.add("blockEntities", blockEntities);
            result.addProperty("blockEntitiesTruncated", blockEntitiesTruncated);
        }

        List<Map.Entry<String, Integer>> summary = new ArrayList<>(counts.entrySet());
        summary.sort((a, b) -> {
            int byCount = Integer.compare(b.getValue(), a.getValue());
            return byCount != 0 ? byCount : a.getKey().compareTo(b.getKey());
        });
        JsonArray countArray = new JsonArray();
        if (spec.summary()) {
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
        QueryRequests.QuerySpec spec = context.spec;
        Set<Long> loadedChunks = new LinkedHashSet<>();
        Set<Long> unloadedChunks = new LinkedHashSet<>();
        for (int cx = spec.x1() >> 4; cx <= spec.x2() >> 4; cx++) {
            for (int cz = spec.z1() >> 4; cz <= spec.z2() >> 4; cz++) {
                if (level.getChunkSource().getChunkNow(cx, cz) == null) {
                    unloadedChunks.add(Format.chunkKey(cx, cz));
                } else {
                    loadedChunks.add(Format.chunkKey(cx, cz));
                }
            }
        }

        AABB area = new AABB(
                spec.x1(), spec.y1(), spec.z1(),
                spec.x2() + 1.0, spec.y2() + 1.0, spec.z2() + 1.0);
        List<Entity> matched = new ArrayList<>();
        for (Entity entity : level.getEntities(EntityTypeTest.forClass(Entity.class), area, Entity::isAlive)) {
            String typeId = BuiltInRegistries.ENTITY_TYPE.getKey(entity.getType()).toString();
            if (spec.entityType() == null || spec.entityType().equals(typeId)) {
                matched.add(entity);
            }
        }
        matched.sort(Comparator
                .comparing((Entity entity) -> BuiltInRegistries.ENTITY_TYPE.getKey(entity.getType()).toString())
                .thenComparingDouble(Entity::getY)
                .thenComparingDouble(Entity::getX)
                .thenComparingDouble(Entity::getZ));

        int returned = Math.min(matched.size(), spec.limit());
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
            hit.addProperty("x", Format.round(entity.getX(), 3));
            hit.addProperty("y", Format.round(entity.getY(), 3));
            hit.addProperty("z", Format.round(entity.getZ(), 3));
            hit.addProperty("yaw", Format.round(entity.getYRot(), 3));
            hit.addProperty("pitch", Format.round(entity.getXRot(), 3));
            if (spec.includeNbt()) {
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
        result.add("from", intArray(spec.x1(), spec.y1(), spec.z1()));
        result.add("to", intArray(spec.x2(), spec.y2(), spec.z2()));
        result.addProperty("clampedY", spec.clampedY());
        result.addProperty("limit", spec.limit());
        result.addProperty("matched", matched.size());
        result.addProperty("returned", returned);
        result.addProperty("truncated", matched.size() > returned);
        result.addProperty("includeNbt", spec.includeNbt());
        if (spec.entityType() == null) {
            result.add("entityType", JsonNull.INSTANCE);
        } else {
            result.addProperty("entityType", spec.entityType());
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

    private JsonObject queryHeightmap(Level level, QueryContext context, String source) {
        QueryRequests.QuerySpec spec = context.spec;
        int width = spec.x2() - spec.x1() + 1;
        int depth = spec.z2() - spec.z1() + 1;
        JsonArray ys = new JsonArray();
        JsonArray topBlocks = spec.includeTopBlock() ? new JsonArray() : null;
        Set<Long> loadedChunks = new LinkedHashSet<>();
        Set<Long> unloadedChunks = new LinkedHashSet<>();
        Integer minTop = null;
        Integer maxTop = null;

        for (int z = spec.z1(); z <= spec.z2(); z++) {
            for (int x = spec.x1(); x <= spec.x2(); x++) {
                int cx = x >> 4;
                int cz = z >> 4;
                LevelChunk chunk = level.getChunkSource().getChunkNow(cx, cz);
                if (chunk == null) {
                    unloadedChunks.add(Format.chunkKey(cx, cz));
                    ys.add(JsonNull.INSTANCE);
                    if (topBlocks != null) {
                        topBlocks.add(JsonNull.INSTANCE);
                    }
                    continue;
                }
                loadedChunks.add(Format.chunkKey(cx, cz));
                int firstAirY = level.getHeight(spec.heightmap(), x, z);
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
        result.addProperty("heightmap", spec.heightmap().getSerializedName());
        result.add("from", intArray(spec.x1(), spec.z1()));
        result.add("to", intArray(spec.x2(), spec.z2()));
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
        if (request.includeLayers() && scan.layers() != null) {
            result.addProperty("includeLayers", true);
            JsonArray layersArr = new JsonArray();
            for (List<TerrainSampler.SurfaceLayer> colLayers : scan.layers()) {
                if (colLayers == null) {
                    layersArr.add(JsonNull.INSTANCE);
                    continue;
                }
                JsonArray col = new JsonArray();
                for (TerrainSampler.SurfaceLayer layer : colLayers) {
                    JsonArray entry = new JsonArray();
                    entry.add(layer.groundY());
                    if (layer.ceilingY() == TerrainSampler.NO_VALUE) {
                        entry.add(JsonNull.INSTANCE);
                    } else {
                        entry.add(layer.ceilingY());
                    }
                    entry.add(layer.surfaceIndex());
                    entry.add(layer.gapHeight());
                    col.add(entry);
                }
                layersArr.add(col);
            }
            result.add("layers", layersArr);
        }
        String warning = buildWarning(scan.loadedChunks().size(), scan.unloadedChunks().size(), meta.jobActive());
        if (warning != null) {
            result.addProperty("warning", warning);
        }
        return result;
    }

    private JsonObject querySpaceRadar(
            Level level,
            RequestMeta meta,
            SpaceAnalyzer.RadarRequest request,
            String source) {
        Set<Long> loadedChunks = new LinkedHashSet<>();
        Set<Long> unloadedChunks = new LinkedHashSet<>();
        JsonObject payload = SpaceAnalyzer.analyzeRadar(level, request, loadedChunks, unloadedChunks);
        JsonObject result = baseResult(level, meta, source, loadedChunks.size(), unloadedChunks);
        result.addProperty("kind", "space");
        for (var entry : payload.entrySet()) {
            result.add(entry.getKey(), entry.getValue());
        }
        String warning = buildWarning(loadedChunks.size(), unloadedChunks.size(), meta.jobActive());
        if (warning != null) {
            result.addProperty("warning", warning);
        }
        return result;
    }

    private JsonObject querySpaceCavities(
            Level level,
            RequestMeta meta,
            SpaceAnalyzer.CavitiesRequest request,
            String source) {
        Set<Long> loadedChunks = new LinkedHashSet<>();
        Set<Long> unloadedChunks = new LinkedHashSet<>();
        JsonObject payload = SpaceAnalyzer.analyzeCavities(level, request, loadedChunks, unloadedChunks);
        JsonObject result = baseResult(level, meta, source, loadedChunks.size(), unloadedChunks);
        result.addProperty("kind", "space");
        for (var entry : payload.entrySet()) {
            result.add(entry.getKey(), entry.getValue());
        }
        String warning = buildWarning(loadedChunks.size(), unloadedChunks.size(), meta.jobActive());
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
            List<QueryRequests.BlockMatcher> filters,
            Map<BlockState, Boolean> cache) {
        if (filters.isEmpty()) {
            return true;
        }
        Boolean cached = cache.get(state);
        if (cached != null) {
            return cached;
        }
        boolean result = false;
        for (QueryRequests.BlockMatcher filter : filters) {
            if (filter.matches(state)) {
                result = true;
                break;
            }
        }
        cache.put(state, result);
        return result;
    }

    private record RequestMeta(
            String requestId,
            boolean jobActive,
            String jobId,
            int jobDone,
            int jobTotal) {
    }

    private record QueryContext(
            QueryRequests.QuerySpec spec,
            String requestId,
            boolean jobActive,
            String jobId,
            int jobDone,
            int jobTotal) {
        RequestMeta meta() {
            return new RequestMeta(
                    requestId, jobActive, jobId, jobDone, jobTotal);
        }
    }

}
