package crkcel.mcpForMinecraft.client.world;

import com.google.gson.JsonArray;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.util.Blocks;
import crkcel.mcpForMinecraft.client.util.Format;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.LightLayer;
import net.minecraft.world.level.block.DoorBlock;
import net.minecraft.world.level.block.LadderBlock;
import net.minecraft.world.level.block.LiquidBlock;
import net.minecraft.world.level.block.StairBlock;
import net.minecraft.world.level.block.TrapDoorBlock;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.chunk.LevelChunk;
import net.minecraft.world.level.material.FluidState;
import net.minecraft.world.level.material.Fluids;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * 3D spatial analyzers for LLM perception:
 * - "radar": egocentric 8-direction obstacle/drop/hazard rays + nearby POI summary.
 * - "cavities": 3D walkable air cavity segmentation + portal/stair/door connectivity graph.
 */
public final class SpaceAnalyzer {
    public static final int DEFAULT_RADAR_RADIUS = 12;
    public static final int MAX_RADAR_RADIUS = 24;
    public static final int MAX_CAVITY_VOLUME = 65_536;
    public static final int DEFAULT_MAX_SPACES = 12;

    private static final String[] DIR_NAMES = {"N", "NE", "E", "SE", "S", "SW", "W", "NW"};
    private static final int[][] DIR_STEPS = {
            {0, -1}, {1, -1}, {1, 0}, {1, 1}, {0, 1}, {-1, 1}, {-1, 0}, {-1, -1}
    };

    private SpaceAnalyzer() {
    }

    public record RadarRequest(int cx, int cy, int cz, int radius) {
    }

    public record CavitiesRequest(int x1, int y1, int z1, int x2, int y2, int z2, int maxSpaces, int playerX, int playerY, int playerZ) {
    }

    public static JsonObject analyzeRadar(Level level, RadarRequest req, Set<Long> loadedChunks, Set<Long> unloadedChunks) {
        JsonObject data = new JsonObject();
        data.addProperty("mode", "radar");
        data.add("center", intArray(req.cx(), req.cy(), req.cz()));
        data.addProperty("radius", req.radius());

        BlockPos.MutableBlockPos pos = new BlockPos.MutableBlockPos();
        int minY = level.getMinY();
        int maxY = level.getMaxY();

        // 8-direction rays at foot/eye level
        JsonArray sectors = new JsonArray();
        for (int d = 0; d < DIR_NAMES.length; d++) {
            int dx = DIR_STEPS[d][0];
            int dz = DIR_STEPS[d][1];
            double stepLen = (dx != 0 && dz != 0) ? Math.sqrt(2.0) : 1.0;

            Integer wallDist = null;
            String wallBlock = null;
            Integer dropDist = null;
            Integer dropDepth = null;
            String hazard = null;
            Integer hazardDist = null;
            String opening = null;
            Integer openingDist = null;

            int steps = Math.max(1, (int) Math.floor(req.radius() / stepLen));
            for (int step = 1; step <= steps; step++) {
                int x = req.cx() + dx * step;
                int z = req.cz() + dz * step;
                int dist = (int) Math.round(step * stepLen);

                LevelChunk chunk = getChunkTracked(level, x >> 4, z >> 4, loadedChunks, unloadedChunks);
                if (chunk == null) {
                    break;
                }

                BlockState foot = getState(chunk, pos, x, req.cy(), z, minY, maxY);
                BlockState eye = getState(chunk, pos, x, req.cy() + 1, z, minY, maxY);
                BlockState below = getState(chunk, pos, x, req.cy() - 1, z, minY, maxY);

                // Check openings (door/stairs/ladder)
                if (opening == null) {
                    String openKind = portalKind(foot);
                    if (openKind == null) {
                        openKind = portalKind(eye);
                    }
                    if (openKind != null) {
                        opening = openKind;
                        openingDist = dist;
                    }
                }

                // Check hazards at foot or below
                if (hazard == null) {
                    String hz = hazardKind(foot);
                    if (hz == null) {
                        hz = hazardKind(below);
                    }
                    if (hz != null) {
                        hazard = hz;
                        hazardDist = dist;
                    }
                }

                // Check blocking wall (either foot or eye is solid and not a door/trapdoor)
                if (wallDist == null) {
                    boolean footBlocked = isSolidObstacle(level, pos.set(x, req.cy(), z), foot);
                    boolean eyeBlocked = isSolidObstacle(level, pos.set(x, req.cy() + 1, z), eye);
                    if (footBlocked || eyeBlocked) {
                        wallDist = dist;
                        BlockState blocker = footBlocked ? foot : eye;
                        wallBlock = shortId(blocker);
                        break;
                    }
                }

                // Check drop-off (empty below for >= 3 blocks)
                if (dropDist == null && !isSupporting(level, pos.set(x, req.cy() - 1, z), below)) {
                    int depth = 1;
                    for (int dy = 2; dy <= 12; dy++) {
                        int y = req.cy() - dy;
                        if (y < minY) {
                            depth = dy;
                            break;
                        }
                        BlockState s = chunk.getBlockState(pos.set(x, y, z));
                        if (isSupporting(level, pos, s) || isWater(s)) {
                            break;
                        }
                        depth = dy;
                    }
                    if (depth >= 3) {
                        dropDist = dist;
                        dropDepth = depth;
                    }
                }
            }

            JsonObject sector = new JsonObject();
            sector.addProperty("dir", DIR_NAMES[d]);
            if (wallDist != null) {
                sector.addProperty("wallDist", wallDist);
                sector.addProperty("wallBlock", wallBlock);
            }
            if (dropDist != null) {
                sector.addProperty("dropDist", dropDist);
                sector.addProperty("dropDepth", dropDepth);
            }
            if (hazard != null) {
                sector.addProperty("hazard", hazard);
                sector.addProperty("hazardDist", hazardDist);
            }
            if (opening != null) {
                sector.addProperty("opening", opening);
                sector.addProperty("openingDist", openingDist);
            }
            sectors.add(sector);
        }
        data.add("sectors", sectors);

        // Nearby POI scan within +/- radius (horizontal) and +/- 6 (vertical)
        int yStart = Math.max(minY, req.cy() - 6);
        int yEnd = Math.min(maxY, req.cy() + 6);
        Map<String, List<PoiHit>> poisByCategory = new LinkedHashMap<>();
        LevelChunk cached = null;
        int cachedCx = Integer.MIN_VALUE;
        int cachedCz = Integer.MIN_VALUE;

        for (int y = yStart; y <= yEnd; y++) {
            for (int z = req.cz() - req.radius(); z <= req.cz() + req.radius(); z++) {
                int cz = z >> 4;
                for (int x = req.cx() - req.radius(); x <= req.cx() + req.radius(); x++) {
                    int cx = x >> 4;
                    if (cached == null || cx != cachedCx || cz != cachedCz) {
                        cachedCx = cx;
                        cachedCz = cz;
                        cached = getChunkTracked(level, cx, cz, loadedChunks, unloadedChunks);
                    }
                    if (cached == null) {
                        continue;
                    }
                    BlockState state = cached.getBlockState(pos.set(x, y, z));
                    if (state.isAir()) {
                        continue;
                    }
                    String poiCat = poiCategory(state);
                    if (poiCat == null) {
                        continue;
                    }
                    int distSq = (x - req.cx()) * (x - req.cx())
                            + (y - req.cy()) * (y - req.cy())
                            + (z - req.cz()) * (z - req.cz());
                    if (distSq > req.radius() * req.radius()) {
                        continue;
                    }
                    poisByCategory.computeIfAbsent(poiCat, k -> new ArrayList<>())
                            .add(new PoiHit(shortId(state), x, y, z, distSq));
                }
            }
        }

        JsonObject pois = new JsonObject();
        for (Map.Entry<String, List<PoiHit>> entry : poisByCategory.entrySet()) {
            List<PoiHit> hits = entry.getValue();
            hits.sort(Comparator.comparingInt(PoiHit::distSq));
            JsonObject catObj = new JsonObject();
            catObj.addProperty("count", hits.size());
            JsonArray nearest = new JsonArray();
            int cap = Math.min(4, hits.size());
            for (int i = 0; i < cap; i++) {
                PoiHit hit = hits.get(i);
                JsonObject h = new JsonObject();
                h.addProperty("block", hit.block());
                h.add("pos", intArray(hit.x(), hit.y(), hit.z()));
                h.addProperty("dist", Format.round(Math.sqrt(hit.distSq()), 1));
                nearest.add(h);
            }
            catObj.add("nearest", nearest);
            pois.add(entry.getKey(), catObj);
        }
        data.add("pois", pois);
        return data;
    }

    public static JsonObject analyzeCavities(Level level, CavitiesRequest req, Set<Long> loadedChunks, Set<Long> unloadedChunks) {
        int sx = req.x2() - req.x1() + 1;
        int sy = req.y2() - req.y1() + 1;
        int sz = req.z2() - req.z1() + 1;
        int yStride = sx * sz;
        int total = sx * sy * sz;

        // 0 = not walkable, 1 = walkable air, 2 = walkable portal (door/stairs/ladder/trapdoor)
        byte[] walkable = new byte[total];
        int[] component = new int[total];
        java.util.Arrays.fill(component, -1);

        BlockPos.MutableBlockPos pos = new BlockPos.MutableBlockPos();
        int minY = level.getMinY();
        int maxY = level.getMaxY();

        LevelChunk cached = null;
        int cachedCx = Integer.MIN_VALUE;
        int cachedCz = Integer.MIN_VALUE;

        for (int ly = 0; ly < sy; ly++) {
            int y = req.y1() + ly;
            for (int lz = 0; lz < sz; lz++) {
                int z = req.z1() + lz;
                int cz = z >> 4;
                for (int lx = 0; lx < sx; lx++) {
                    int x = req.x1() + lx;
                    int cx = x >> 4;
                    if (cached == null || cx != cachedCx || cz != cachedCz) {
                        cachedCx = cx;
                        cachedCz = cz;
                        cached = getChunkTracked(level, cx, cz, loadedChunks, unloadedChunks);
                    }
                    if (cached == null) {
                        continue;
                    }
                    BlockState foot = cached.getBlockState(pos.set(x, y, z));
                    if (isLava(foot)) {
                        continue;
                    }
                    String pKind = portalKind(foot);
                    if (pKind != null) {
                        walkable[ly * yStride + lz * sx + lx] = 2;
                        continue;
                    }
                    BlockState head = y + 1 <= maxY ? cached.getBlockState(pos.set(x, y + 1, z)) : foot;
                    BlockState below = y - 1 >= minY ? cached.getBlockState(pos.set(x, y - 1, z)) : foot;
                    if (!isSolidObstacle(level, pos.set(x, y, z), foot)
                            && !isSolidObstacle(level, pos.set(x, y + 1, z), head)
                            && !isLava(head)
                            && isSupporting(level, pos.set(x, y - 1, z), below)) {
                        walkable[ly * yStride + lz * sx + lx] = 1;
                    }
                }
            }
        }

        // BFS connected components over walkable air cells (value == 1)
        List<CavityStats> cavities = new ArrayList<>();
        ArrayDeque<Integer> queue = new ArrayDeque<>();
        int[] dx4 = {1, -1, 0, 0};
        int[] dz4 = {0, 0, 1, -1};

        for (int idx = 0; idx < total; idx++) {
            if (walkable[idx] != 1 || component[idx] != -1) {
                continue;
            }
            int compId = cavities.size();
            CavityStats stats = new CavityStats(compId);
            component[idx] = compId;
            queue.add(idx);

            while (!queue.isEmpty()) {
                int cur = queue.poll();
                int ly = cur / yStride;
                int rem = cur - ly * yStride;
                int lz = rem / sx;
                int lx = rem - lz * sx;
                int wx = req.x1() + lx;
                int wy = req.y1() + ly;
                int wz = req.z1() + lz;

                stats.addCell(wx, wy, wz);
                pos.set(wx, wy, wz);
                if (level.canSeeSky(pos)) {
                    stats.skyCells++;
                }
                stats.lightSum += Math.max(
                        level.getBrightness(LightLayer.SKY, pos),
                        level.getBrightness(LightLayer.BLOCK, pos));

                // Measure local ceiling clearance (up to 12)
                int clearance = 0;
                for (int cy = 1; cy <= 12 && wy + cy <= maxY; cy++) {
                    BlockState above = level.getBlockState(pos.set(wx, wy + cy, wz));
                    if (isSolidObstacle(level, pos, above)) {
                        break;
                    }
                    clearance++;
                }
                stats.clearanceSum += clearance;

                // Record floor material
                if (wy - 1 >= minY) {
                    BlockState floorState = level.getBlockState(pos.set(wx, wy - 1, wz));
                    String fid = shortId(floorState);
                    stats.floorCounts.merge(fid, 1, Integer::sum);
                }

                // Expand 4-neighbors with step up/down (-1, 0, +1)
                for (int d = 0; d < 4; d++) {
                    int nx = lx + dx4[d];
                    int nz = lz + dz4[d];
                    if (nx < 0 || nx >= sx || nz < 0 || nz >= sz) {
                        continue;
                    }
                    for (int dy = -1; dy <= 1; dy++) {
                        int ny = ly + dy;
                        if (ny < 0 || ny >= sy) {
                            continue;
                        }
                        int nIdx = ny * yStride + nz * sx + nx;
                        if (walkable[nIdx] == 1 && component[nIdx] == -1) {
                            component[nIdx] = compId;
                            queue.add(nIdx);
                        }
                    }
                }
            }
            cavities.add(stats);
        }

        // Identify which component contains the player
        int playerComp = -1;
        if (req.playerX() >= req.x1() && req.playerX() <= req.x2()
                && req.playerY() >= req.y1() && req.playerY() <= req.y2()
                && req.playerZ() >= req.z1() && req.playerZ() <= req.z2()) {
            int pIdx = (req.playerY() - req.y1()) * yStride
                    + (req.playerZ() - req.z1()) * sx
                    + (req.playerX() - req.x1());
            playerComp = component[pIdx];
        }

        // Keep significant cavities (size >= 2 or containing player), sorted by cell count desc
        int finalPlayerComp = playerComp;
        List<CavityStats> kept = new ArrayList<>();
        for (CavityStats c : cavities) {
            if (c.cells >= 2 || c.rawId == finalPlayerComp) {
                kept.add(c);
            }
        }
        kept.sort((a, b) -> Integer.compare(b.cells, a.cells));
        boolean truncated = kept.size() > req.maxSpaces();
        if (truncated) {
            kept = kept.subList(0, req.maxSpaces());
        }

        Map<Integer, String> compToLabel = new HashMap<>();
        for (int i = 0; i < kept.size(); i++) {
            compToLabel.put(kept.get(i).rawId, "S" + (i + 1));
        }

        // Scan portals (value == 2) to build inter-cavity links and portal annotations
        Set<String> seenLinks = new LinkedHashSet<>();
        JsonArray links = new JsonArray();
        Map<String, List<String>> spacePortals = new HashMap<>();

        for (int idx = 0; idx < total; idx++) {
            if (walkable[idx] != 2) {
                continue;
            }
            int ly = idx / yStride;
            int rem = idx - ly * yStride;
            int lz = rem / sx;
            int lx = rem - lz * sx;
            int wx = req.x1() + lx;
            int wy = req.y1() + ly;
            int wz = req.z1() + lz;

            BlockState state = level.getBlockState(pos.set(wx, wy, wz));
            String pKind = portalKind(state);
            if (pKind == null) {
                continue;
            }

            Set<String> touching = new LinkedHashSet<>();
            for (int dy = -1; dy <= 1; dy++) {
                int ny = ly + dy;
                if (ny < 0 || ny >= sy) continue;
                for (int d = 0; d < 4; d++) {
                    int nx = lx + dx4[d];
                    int nz = lz + dz4[d];
                    if (nx < 0 || nx >= sx || nz < 0 || nz >= sz) continue;
                    int nComp = component[ny * yStride + nz * sx + nx];
                    String label = compToLabel.get(nComp);
                    if (label != null) {
                        touching.add(label);
                    }
                }
            }
            if (touching.isEmpty()) {
                continue;
            }
            List<String> list = new ArrayList<>(touching);
            String portalDesc = pKind + "@[" + wx + "," + wy + "," + wz + "]";
            for (String label : list) {
                List<String> ps = spacePortals.computeIfAbsent(label, k -> new ArrayList<>());
                if (ps.size() < 8) {
                    ps.add(portalDesc);
                }
            }
            if (list.size() >= 2) {
                String a = list.get(0);
                String b = list.get(1);
                String linkKey = a.compareTo(b) < 0 ? a + "|" + b + "|" + pKind : b + "|" + a + "|" + pKind;
                if (seenLinks.add(linkKey)) {
                    JsonObject link = new JsonObject();
                    link.addProperty("from", a);
                    link.addProperty("to", b);
                    link.addProperty("via", pKind);
                    link.add("pos", intArray(wx, wy, wz));
                    links.add(link);
                }
            }
        }

        // Attach nearby POIs (chests, furnaces, beds, ores, hazards) to adjacent cavities
        Map<String, List<String>> spacePois = new HashMap<>();
        for (int ly = 0; ly < sy; ly++) {
            int y = req.y1() + ly;
            for (int lz = 0; lz < sz; lz++) {
                int z = req.z1() + lz;
                for (int lx = 0; lx < sx; lx++) {
                    int x = req.x1() + lx;
                    int idx = ly * yStride + lz * sx + lx;
                    if (walkable[idx] != 0) {
                        continue;
                    }
                    BlockState state = level.getBlockState(pos.set(x, y, z));
                    if (state.isAir()) {
                        continue;
                    }
                    String poi = poiCategory(state);
                    if (poi == null || "door".equals(poi)) {
                        continue;
                    }
                    // Find first adjacent kept cavity
                    String owner = null;
                    for (int d = 0; d < 4 && owner == null; d++) {
                        int nx = lx + dx4[d];
                        int nz = lz + dz4[d];
                        if (nx >= 0 && nx < sx && nz >= 0 && nz < sz) {
                            owner = compToLabel.get(component[ly * yStride + nz * sx + nx]);
                        }
                    }
                    if (owner == null && ly + 1 < sy) {
                        owner = compToLabel.get(component[(ly + 1) * yStride + lz * sx + lx]);
                    }
                    if (owner != null) {
                        List<String> list = spacePois.computeIfAbsent(owner, k -> new ArrayList<>());
                        if (list.size() < 12) {
                            list.add(shortId(state) + "@[" + x + "," + y + "," + z + "]");
                        }
                    }
                }
            }
        }

        JsonArray spacesArr = new JsonArray();
        for (CavityStats c : kept) {
            String label = compToLabel.get(c.rawId);
            JsonObject obj = new JsonObject();
            obj.addProperty("id", label);
            obj.add("from", intArray(c.minX, c.minY, c.minZ));
            obj.add("to", intArray(c.maxX, c.maxY, c.maxZ));
            obj.addProperty("cells", c.cells);
            obj.addProperty("outdoor", c.cells > 0 && ((double) c.skyCells / c.cells) >= 0.4);
            obj.addProperty("avgClearance", c.cells > 0 ? Format.round((double) c.clearanceSum / c.cells, 1) : 0);
            obj.addProperty("avgLight", c.cells > 0 ? Format.round((double) c.lightSum / c.cells, 1) : 0);
            String topFloor = c.dominantFloor();
            if (topFloor != null) {
                obj.addProperty("floor", topFloor);
            }
            List<String> ps = spacePortals.get(label);
            if (ps != null && !ps.isEmpty()) {
                JsonArray arr = new JsonArray();
                ps.forEach(arr::add);
                obj.add("portals", arr);
            }
            List<String> poiList = spacePois.get(label);
            if (poiList != null && !poiList.isEmpty()) {
                JsonArray arr = new JsonArray();
                poiList.forEach(arr::add);
                obj.add("pois", arr);
            }
            spacesArr.add(obj);
        }

        JsonObject data = new JsonObject();
        data.addProperty("mode", "cavities");
        data.add("from", intArray(req.x1(), req.y1(), req.z1()));
        data.add("to", intArray(req.x2(), req.y2(), req.z2()));
        data.addProperty("totalSpaces", cavities.size());
        data.addProperty("truncated", truncated);
        String playerSpace = compToLabel.get(playerComp);
        if (playerSpace != null) {
            data.addProperty("playerInSpace", playerSpace);
        } else {
            data.add("playerInSpace", JsonNull.INSTANCE);
        }
        data.add("spaces", spacesArr);
        data.add("links", links);
        return data;
    }

    private static LevelChunk getChunkTracked(
            Level level, int cx, int cz, Set<Long> loadedChunks, Set<Long> unloadedChunks) {
        LevelChunk chunk = level.getChunkSource().getChunkNow(cx, cz);
        long key = Format.chunkKey(cx, cz);
        if (chunk == null) {
            unloadedChunks.add(key);
        } else {
            loadedChunks.add(key);
        }
        return chunk;
    }

    private static BlockState getState(
            LevelChunk chunk, BlockPos.MutableBlockPos pos, int x, int y, int z, int minY, int maxY) {
        int cy = Math.clamp(y, minY, maxY);
        return chunk.getBlockState(pos.set(x, cy, z));
    }

    private static boolean isSolidObstacle(Level level, BlockPos pos, BlockState state) {
        if (state.isAir() || state.getBlock() instanceof LiquidBlock) {
            return false;
        }
        if (state.getBlock() instanceof DoorBlock || state.getBlock() instanceof TrapDoorBlock) {
            return false;
        }
        return !state.getCollisionShape(level, pos).isEmpty();
    }

    private static boolean isSupporting(Level level, BlockPos pos, BlockState state) {
        if (state.isAir() || state.getBlock() instanceof LiquidBlock) {
            return false;
        }
        return !state.getCollisionShape(level, pos).isEmpty();
    }

    private static boolean isWater(BlockState state) {
        FluidState fluid = state.getFluidState();
        return !fluid.isEmpty() && (fluid.getType().isSame(Fluids.WATER) || fluid.getType().isSame(Fluids.FLOWING_WATER));
    }

    private static boolean isLava(BlockState state) {
        FluidState fluid = state.getFluidState();
        return !fluid.isEmpty() && (fluid.getType().isSame(Fluids.LAVA) || fluid.getType().isSame(Fluids.FLOWING_LAVA));
    }

    private static String portalKind(BlockState state) {
        if (state.getBlock() instanceof DoorBlock) return "door";
        if (state.getBlock() instanceof StairBlock) return "stairs";
        if (state.getBlock() instanceof LadderBlock) return "ladder";
        if (state.getBlock() instanceof TrapDoorBlock) return "trapdoor";
        return null;
    }

    private static String hazardKind(BlockState state) {
        if (isLava(state)) return "lava";
        if (isWater(state)) return "water";
        String id = shortId(state);
        if (id.equals("magma_block") || id.equals("cactus") || id.equals("sweet_berry_bush")
                || id.equals("fire") || id.equals("soul_fire") || id.equals("campfire")) {
            return id;
        }
        return null;
    }

    private static String poiCategory(BlockState state) {
        if (isLava(state)) return "lava";
        String id = shortId(state);
        if (id.contains("chest") || id.equals("barrel") || id.contains("shulker_box")) return "container";
        if (id.equals("crafting_table") || id.equals("furnace") || id.equals("blast_furnace")
                || id.equals("smoker") || id.contains("anvil") || id.equals("enchanting_table")
                || id.equals("brewing_stand") || id.equals("stonecutter") || id.equals("smithing_table")
                || id.equals("grindstone") || id.equals("loom") || id.equals("cartography_table")) {
            return "workstation";
        }
        if (id.endsWith("_bed")) return "bed";
        if (id.endsWith("_door") && !id.endsWith("trapdoor")) return "door";
        if (id.endsWith("_ore") || id.equals("ancient_debris")) return "ore";
        if (id.equals("nether_portal") || id.equals("end_portal") || id.equals("spawner")) return "special";
        return null;
    }

    private static String shortId(BlockState state) {
        String id = BuiltInRegistries.BLOCK.getKey(state.getBlock()).toString();
        return id.startsWith("minecraft:") ? id.substring("minecraft:".length()) : id;
    }

    private static JsonArray intArray(int... values) {
        JsonArray arr = new JsonArray();
        for (int v : values) {
            arr.add(v);
        }
        return arr;
    }

    private record PoiHit(String block, int x, int y, int z, int distSq) {
    }

    private static final class CavityStats {
        final int rawId;
        int minX = Integer.MAX_VALUE;
        int minY = Integer.MAX_VALUE;
        int minZ = Integer.MAX_VALUE;
        int maxX = Integer.MIN_VALUE;
        int maxY = Integer.MIN_VALUE;
        int maxZ = Integer.MIN_VALUE;
        int cells = 0;
        int skyCells = 0;
        long lightSum = 0;
        long clearanceSum = 0;
        final Map<String, Integer> floorCounts = new HashMap<>();

        CavityStats(int rawId) {
            this.rawId = rawId;
        }

        void addCell(int x, int y, int z) {
            cells++;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
            if (z < minZ) minZ = z;
            if (z > maxZ) maxZ = z;
        }

        String dominantFloor() {
            String best = null;
            int bestCount = 0;
            for (Map.Entry<String, Integer> e : floorCounts.entrySet()) {
                if (e.getValue() > bestCount) {
                    bestCount = e.getValue();
                    best = e.getKey();
                }
            }
            return best;
        }
    }
}
