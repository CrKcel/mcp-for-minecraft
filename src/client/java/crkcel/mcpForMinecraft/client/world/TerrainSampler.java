package crkcel.mcpForMinecraft.client.world;

import crkcel.mcpForMinecraft.client.util.Blocks;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Holder;
import net.minecraft.tags.BlockTags;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.biome.Biome;
import net.minecraft.world.level.block.LiquidBlock;
import net.minecraft.world.level.block.PowderSnowBlock;
import net.minecraft.world.level.block.SnowLayerBlock;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.chunk.LevelChunk;
import net.minecraft.world.level.levelgen.Heightmap;
import net.minecraft.world.level.material.Fluids;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import crkcel.mcpForMinecraft.client.util.Format;

/**
 * Samples the terrain surface below vegetation and fluids.
 * Reads only loaded chunks; never forces chunk loading or generation.
 */
public final class TerrainSampler {
    public static final int MAX_SAMPLES = 65_536;
    public static final int DEFAULT_SAMPLES = 16_384;
    public static final int MAX_AREA = 16_777_216;
    public static final int DEFAULT_SCAN_DEPTH = 96;
    public static final int MAX_STEP = 512;
    public static final int DEFAULT_MAX_LAYERS = 4;
    public static final int MAX_LAYERS = 8;
    public static final int NO_VALUE = Integer.MIN_VALUE;

    private static final int HEIGHTMAP_CORRECTION = 4;

    private TerrainSampler() {
    }

    public record Request(
            int x1, int z1, int x2, int z2,
            int step,
            int maxSamples,
            boolean includeBiome,
            int maxScanDepth,
            boolean includeLayers,
            int maxLayers) {
        public Request(
                int x1, int z1, int x2, int z2,
                int step,
                int maxSamples,
                boolean includeBiome,
                int maxScanDepth) {
            this(x1, z1, x2, z2, step, maxSamples, includeBiome, maxScanDepth, false, DEFAULT_MAX_LAYERS);
        }
    }

    /** A single walk-able/solid surface layer within a vertical column. */
    public record SurfaceLayer(int groundY, int ceilingY, int surfaceIndex, int gapHeight) {
    }

    private record RawLayer(int groundY, int ceilingY, BlockState surface, int gapHeight) {
    }

    public record Plan(int step, int width, int depth) {
        public long samples() {
            return (long) width * depth;
        }

        public int sampledToX(int x1) {
            return x1 + (width - 1) * step;
        }

        public int sampledToZ(int z1) {
            return z1 + (depth - 1) * step;
        }
    }

    public record Result(
            int step, int width, int depth, int sampledToX, int sampledToZ,
            int[] groundY, int[] topY, int[] waterDepth, int[] surfaceIndex,
            int[] biomeIndex, List<String> blockTable, List<String> biomeTable,
            Set<Long> loadedChunks, Set<Long> unloadedChunks,
            int loadedSamples, int unloadedSamples,
            int emptyColumns, int noGroundColumns,
            long scannedBlocks,
            List<List<SurfaceLayer>> layers) {
    }

    public static Plan plan(Request request) {
        int maxSamples = Math.clamp(request.maxSamples, 64, MAX_SAMPLES);
        int step;
        if (request.step > 0) {
            step = Math.clamp(request.step, 1, MAX_STEP);
            Plan plan = planForStep(request, step);
            if (plan.samples() > maxSamples) {
                throw new IllegalArgumentException(
                        "terrain sampling would return " + plan.samples() + " columns; maximum is "
                                + maxSamples + " (increase step or reduce the area)");
            }
            return plan;
        }
        long area = (long) (request.x2 - request.x1 + 1) * (request.z2 - request.z1 + 1);
        step = Math.max(1, (int) Math.ceil(Math.sqrt((double) area / maxSamples)));
        while (step < MAX_STEP) {
            Plan plan = planForStep(request, step);
            if (plan.samples() <= maxSamples) {
                return plan;
            }
            step++;
        }
        throw new IllegalArgumentException(
                "terrain area " + area + " is too large to sample; reduce it or raise maxSamples");
    }

    private static Plan planForStep(Request request, int step) {
        int width = ceilDiv(request.x2 - request.x1 + 1, step);
        int depth = ceilDiv(request.z2 - request.z1 + 1, step);
        return new Plan(step, width, depth);
    }

    public static Result sample(Level level, Request request) {
        Plan plan = plan(request);
        int width = plan.width();
        int depth = plan.depth();
        int step = plan.step();
        int size = width * depth;

        int[] groundY = filled(size, NO_VALUE);
        int[] topY = filled(size, NO_VALUE);
        int[] waterDepth = filled(size, NO_VALUE);
        int[] surfaceIndex = filled(size, -1);
        int[] biomeIndex = filled(size, -1);
        List<List<SurfaceLayer>> columnLayers = request.includeLayers() ? new ArrayList<>(size) : null;
        if (columnLayers != null) {
            for (int i = 0; i < size; i++) {
                columnLayers.add(null);
            }
        }
        int maxLayers = Math.clamp(request.maxLayers(), 1, MAX_LAYERS);
        List<String> blockTable = new ArrayList<>();
        List<String> biomeTable = new ArrayList<>();
        Map<String, Integer> blockIds = new HashMap<>();
        Map<String, Integer> biomeIds = new HashMap<>();
        Set<Long> loadedChunks = new LinkedHashSet<>();
        Set<Long> unloadedChunks = new LinkedHashSet<>();
        int loadedSamples = 0;
        int unloadedSamples = 0;
        int emptyColumns = 0;
        int noGroundColumns = 0;
        long scanned = 0;

        int minY = level.getMinY();
        BlockPos.MutableBlockPos pos = new BlockPos.MutableBlockPos();
        LevelChunk cachedChunk = null;
        int cachedChunkX = Integer.MIN_VALUE;
        int cachedChunkZ = Integer.MIN_VALUE;
        boolean includeBiome = request.includeBiome();

        for (int iz = 0; iz < depth; iz++) {
            int z = request.z1() + iz * step;
            int cz = z >> 4;
            for (int ix = 0; ix < width; ix++) {
                int x = request.x1() + ix * step;
                int cx = x >> 4;
                int index = iz * width + ix;

                if (cachedChunk == null || cx != cachedChunkX || cz != cachedChunkZ) {
                    cachedChunkX = cx;
                    cachedChunkZ = cz;
                    cachedChunk = level.getChunkSource().getChunkNow(cx, cz);
                }
                if (cachedChunk == null) {
                    unloadedChunks.add(Format.chunkKey(cx, cz));
                    unloadedSamples++;
                    continue;
                }
                loadedChunks.add(Format.chunkKey(cx, cz));
                loadedSamples++;

                Column column = scanColumn(
                        level, cachedChunk, x, z, minY, request.maxScanDepth(),
                        request.includeLayers(), maxLayers, pos);
                scanned += column.scannedBlocks();
                if (column.empty()) {
                    emptyColumns++;
                    continue;
                }
                topY[index] = column.topY();
                if (column.groundY() == NO_VALUE) {
                    noGroundColumns++;
                    continue;
                }
                groundY[index] = column.groundY();
                waterDepth[index] = column.waterDepth();
                surfaceIndex[index] = intern(Blocks.stringify(column.surface()), blockIds, blockTable);

                if (columnLayers != null && column.rawLayers() != null) {
                    List<SurfaceLayer> resolved = new ArrayList<>(column.rawLayers().size());
                    for (RawLayer raw : column.rawLayers()) {
                        int sIdx = intern(Blocks.stringify(raw.surface()), blockIds, blockTable);
                        resolved.add(new SurfaceLayer(raw.groundY(), raw.ceilingY(), sIdx, raw.gapHeight()));
                    }
                    columnLayers.set(index, resolved);
                }

                if (includeBiome) {
                    pos.set(x, column.groundY(), z);
                    Holder<Biome> biome = level.getBiome(pos);
                    String id = biome.getRegisteredName();
                    if (id.isEmpty()) {
                        id = "unknown";
                    }
                    biomeIndex[index] = intern(id, biomeIds, biomeTable);
                }
            }
        }

        return new Result(
                step, width, depth, plan.sampledToX(request.x1()), plan.sampledToZ(request.z1()),
                groundY, topY, waterDepth, surfaceIndex,
                biomeIndex, blockTable, biomeTable,
                loadedChunks, unloadedChunks,
                loadedSamples, unloadedSamples,
                emptyColumns, noGroundColumns,
                scanned,
                columnLayers);
    }

    /**
     * Pure column layer detector for unit tests and multi-layer scanning.
     * Index 0 corresponds to {@code minY}, index {@code solid.length - 1} to topY.
     * Returns surfaces from highest to lowest, recording any solid ceiling above each lower surface.
     */
    public static List<SurfaceLayer> detectLayers(boolean[] solid, int[] surfaceIds, int minY, int maxLayers) {
        List<SurfaceLayer> out = new ArrayList<>();
        if (solid == null || solid.length == 0 || maxLayers <= 0) {
            return out;
        }
        int cap = Math.clamp(maxLayers, 1, MAX_LAYERS);
        boolean inSolid = false;
        int lastSolidBottomY = NO_VALUE;
        for (int i = solid.length - 1; i >= 0; i--) {
            int y = minY + i;
            if (solid[i]) {
                if (!inSolid) {
                    int ceilingY = lastSolidBottomY;
                    int gap = ceilingY == NO_VALUE ? 0 : Math.max(0, ceilingY - y - 1);
                    int sIdx = surfaceIds != null && i < surfaceIds.length ? surfaceIds[i] : 0;
                    out.add(new SurfaceLayer(y, ceilingY, sIdx, gap));
                    if (out.size() >= cap) {
                        break;
                    }
                    inSolid = true;
                }
            } else {
                if (inSolid) {
                    lastSolidBottomY = y + 1;
                    inSolid = false;
                }
            }
        }
        return out;
    }

    private static Column scanColumn(
            Level level,
            LevelChunk chunk,
            int x,
            int z,
            int minY,
            int maxScanDepth,
            boolean includeLayers,
            int maxLayers,
            BlockPos.MutableBlockPos pos) {
        int firstAirY = level.getHeight(Heightmap.Types.WORLD_SURFACE, x, z);
        int topY = Math.max(minY, firstAirY - 1);
        long scanned = 0;

        pos.set(x, topY, z);
        BlockState topState = chunk.getBlockState(pos);
        scanned++;
        for (int i = 0; i < HEIGHTMAP_CORRECTION && topState.isAir() && topY > minY; i++) {
            topY--;
            pos.set(x, topY, z);
            topState = chunk.getBlockState(pos);
            scanned++;
        }
        if (topState.isAir()) {
            // Whole column is air (e.g. above void or heightmap empty): report it
            // as empty, not as "no ground within scan depth".
            return new Column(NO_VALUE, NO_VALUE, NO_VALUE, true, null, scanned, null);
        }

        int groundY = NO_VALUE;
        int waterTopY = NO_VALUE;
        BlockState surface = null;
        List<RawLayer> rawLayers = includeLayers ? new ArrayList<>() : null;
        boolean inSolid = false;
        int lastSolidBottomY = NO_VALUE;
        int minScanY = Math.max(minY, topY - maxScanDepth + 1);

        for (int y = topY; y >= minScanY; y--) {
            pos.set(x, y, z);
            BlockState state = chunk.getBlockState(pos);
            scanned++;
            boolean isGroundSolid = false;
            if (!state.isAir()) {
                if (state.getBlock() instanceof LiquidBlock) {
                    if (groundY == NO_VALUE && waterTopY == NO_VALUE && state.getFluidState().getType().isSame(Fluids.WATER)) {
                        waterTopY = y;
                    }
                } else if (!(state.is(BlockTags.LEAVES, ignored -> true)
                        || state.is(BlockTags.LOGS, ignored -> true)
                        || state.getBlock() instanceof SnowLayerBlock
                        || state.getBlock() instanceof PowderSnowBlock)
                        && state.isCollisionShapeFullBlock(level, pos)) {
                    isGroundSolid = true;
                }
            }

            if (isGroundSolid) {
                if (groundY == NO_VALUE) {
                    groundY = y;
                    surface = state;
                }
                if (!includeLayers) {
                    break;
                }
                if (!inSolid) {
                    int ceilingY = lastSolidBottomY;
                    int gap = ceilingY == NO_VALUE ? 0 : Math.max(0, ceilingY - y - 1);
                    rawLayers.add(new RawLayer(y, ceilingY, state, gap));
                    if (rawLayers.size() >= maxLayers) {
                        break;
                    }
                    inSolid = true;
                }
            } else if (inSolid) {
                lastSolidBottomY = y + 1;
                inSolid = false;
            }
        }

        int waterDepth = groundY == NO_VALUE || waterTopY == NO_VALUE
                ? 0
                : Math.max(0, waterTopY - groundY);
        return new Column(topY, groundY, waterDepth, false, surface, scanned, rawLayers);
    }

    private static int[] filled(int size, int value) {
        int[] values = new int[size];
        java.util.Arrays.fill(values, value);
        return values;
    }

    private static int ceilDiv(int value, int step) {
        return (value + step - 1) / step;
    }

    private static int intern(String value, Map<String, Integer> indices, List<String> table) {
        Integer index = indices.get(value);
        if (index != null) {
            return index;
        }
        int next = table.size();
        table.add(value);
        indices.put(value, next);
        return next;
    }

    private record Column(
            int topY,
            int groundY,
            int waterDepth,
            boolean empty,
            BlockState surface,
            long scannedBlocks,
            List<RawLayer> rawLayers) {
    }
}
