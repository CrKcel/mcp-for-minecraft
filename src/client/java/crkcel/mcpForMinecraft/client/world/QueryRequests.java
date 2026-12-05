package crkcel.mcpForMinecraft.client.world;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.levelgen.Heightmap;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.block.state.properties.Property;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * World-query request parsing: region/spec validation, block filters and the
 * terrain request. Extracted from WorldQueryService so the wire-facing parsing
 * lives apart from the world scanning and serialization.
 */
final class QueryRequests {
    static final int MAX_VOLUME = 1_000_000;
    /** Rejects degenerate thin strips that span millions of chunks despite a legal volume. */
    static final int MAX_CHUNK_SPAN = 4096;
    static final int MAX_HEIGHTMAP_COLUMNS = 16_384;
    static final int MAX_RETURNED = 10_000;
    static final int MAX_COMPACT_RETURNED = 262_144;
    static final int DEFAULT_LIMIT = 1_000;
    static final int DEFAULT_COMPACT_LIMIT = 100_000;
    static final int MAX_ENTITY_RETURNED = 500;
    static final int DEFAULT_ENTITY_LIMIT = 100;
    static final int COORD_LIMIT = 30_000_000;
    static final String HEIGHTMAP_CHOICES =
            "WORLD_SURFACE, OCEAN_FLOOR, MOTION_BLOCKING, MOTION_BLOCKING_NO_LEAVES";

    private QueryRequests() {
    }

    record QuerySpec(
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
            boolean compact,
            boolean includeBlockEntities) {
    }

    static final class QueryException extends RuntimeException {
        final String code;

        QueryException(String code, String message) {
            super(message);
            this.code = code;
        }
    }

    record BlockMatcher(String prefix, boolean wildcard, Map<String, String> props) {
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

    static TerrainSampler.Request parseTerrainRequest(JsonObject message) {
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
        boolean includeLayers = message.has("includeLayers") && message.get("includeLayers").getAsBoolean();
        int maxLayers = message.has("maxLayers")
                ? Math.clamp(message.get("maxLayers").getAsInt(), 1, TerrainSampler.MAX_LAYERS)
                : TerrainSampler.DEFAULT_MAX_LAYERS;
        TerrainSampler.Request request = new TerrainSampler.Request(
                x1, z1, x2, z2, step, maxSamples, includeBiome, maxScanDepth, includeLayers, maxLayers);
        try {
            TerrainSampler.plan(request);
        } catch (IllegalArgumentException e) {
            throw new QueryException("too_many_samples", e.getMessage());
        }
        return request;
    }

    static QuerySpec parseSpec(JsonObject message, String kind, Level level) {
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
                    List.of(), true, 0, false, type, includeTopBlock, false, null, false, false, false);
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
                    Heightmap.Types.WORLD_SURFACE, false, false, entityType, includeNbt, false, false);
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
        boolean includeBlockEntities = message.has("includeBlockEntities") && message.get("includeBlockEntities").getAsBoolean();
        if (message.has("limit")) {
            int max = compact ? MAX_COMPACT_RETURNED : MAX_RETURNED;
            int min = summary ? 0 : 1;
            limit = Math.clamp(message.get("limit").getAsInt(), min, max);
        } else if (compact) {
            limit = DEFAULT_COMPACT_LIMIT;
        }
        List<BlockMatcher> filters = parseFilters(message);
        return new QuerySpec(
                kind, x1, y1, z1, x2, y2, z2, clampedY,
                filters, skipAir, limit, summary, Heightmap.Types.WORLD_SURFACE, false,
                includeData, null, false, compact, includeBlockEntities);
    }

    static SpaceAnalyzer.RadarRequest parseRadarRequest(JsonObject message, int defaultX, int defaultY, int defaultZ, Level level) {
        int cx = defaultX;
        int cy = defaultY;
        int cz = defaultZ;
        if (message.has("center") && !message.get("center").isJsonNull()) {
            int[] c = readInts(message, "center", 3);
            validateXZ(c[0]);
            validateXZ(c[2]);
            cx = c[0];
            cy = Math.clamp(c[1], level.getMinY(), level.getMaxY());
            cz = c[2];
        }
        int radius = message.has("radius")
                ? Math.clamp(message.get("radius").getAsInt(), 4, SpaceAnalyzer.MAX_RADAR_RADIUS)
                : SpaceAnalyzer.DEFAULT_RADAR_RADIUS;
        return new SpaceAnalyzer.RadarRequest(cx, cy, cz, radius);
    }

    static SpaceAnalyzer.CavitiesRequest parseCavitiesRequest(JsonObject message, int playerX, int playerY, int playerZ, Level level) {
        int minY = level.getMinY();
        int maxY = level.getMaxY();
        int x1, y1, z1, x2, y2, z2;
        if (message.has("from") && message.has("to")) {
            int[] from = readInts(message, "from", 3);
            int[] to = readInts(message, "to", 3);
            validateXZ(from[0]);
            validateXZ(from[2]);
            validateXZ(to[0]);
            validateXZ(to[2]);
            x1 = Math.min(from[0], to[0]);
            x2 = Math.max(from[0], to[0]);
            z1 = Math.min(from[2], to[2]);
            z2 = Math.max(from[2], to[2]);
            int rawY1 = Math.min(from[1], to[1]);
            int rawY2 = Math.max(from[1], to[1]);
            if (rawY2 < minY || rawY1 > maxY) {
                throw new QueryException("outside_height",
                        "Y range " + rawY1 + ".." + rawY2 + " does not intersect world height " + minY + ".." + maxY);
            }
            y1 = Math.max(rawY1, minY);
            y2 = Math.min(rawY2, maxY);
        } else {
            int radius = message.has("radius")
                    ? Math.clamp(message.get("radius").getAsInt(), 4, 24)
                    : 16;
            x1 = playerX - radius;
            x2 = playerX + radius;
            z1 = playerZ - radius;
            z2 = playerZ + radius;
            y1 = Math.max(minY, playerY - 8);
            y2 = Math.min(maxY, playerY + 12);
        }
        long volume = (long) (x2 - x1 + 1) * (y2 - y1 + 1) * (z2 - z1 + 1);
        if (volume > SpaceAnalyzer.MAX_CAVITY_VOLUME) {
            throw new QueryException("volume_too_large",
                    "space cavities volume is " + volume + " blocks; maximum is " + SpaceAnalyzer.MAX_CAVITY_VOLUME);
        }
        validateChunkSpan(x1, x2, z1, z2);
        int maxSpaces = message.has("maxSpaces")
                ? Math.clamp(message.get("maxSpaces").getAsInt(), 1, 32)
                : SpaceAnalyzer.DEFAULT_MAX_SPACES;
        return new SpaceAnalyzer.CavitiesRequest(x1, y1, z1, x2, y2, z2, maxSpaces, playerX, playerY, playerZ);
    }

    static void validateChunkSpan(int x1, int x2, int z1, int z2) {
        long spanX = ((long) (x2 >> 4)) - (x1 >> 4) + 1;
        long spanZ = ((long) (z2 >> 4)) - (z1 >> 4) + 1;
        if (spanX > MAX_CHUNK_SPAN || spanZ > MAX_CHUNK_SPAN) {
            throw new QueryException("span_too_large",
                    "query spans " + spanX + "x" + spanZ + " chunks; an axis may span at most "
                            + MAX_CHUNK_SPAN + " chunks (narrow the region or split the query)");
        }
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

    @SuppressWarnings({"rawtypes", "unchecked"})
    static String propertyValue(BlockState state, String name) {
        for (var property : state.getProperties()) {
            if (property.getName().equals(name)) {
                Comparable value = state.getValue((Property) property);
                return ((Property) property).getName(value);
            }
        }
        return null;
    }
}
