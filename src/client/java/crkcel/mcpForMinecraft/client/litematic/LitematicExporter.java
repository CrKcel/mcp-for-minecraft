package crkcel.mcpForMinecraft.client.litematic;

import crkcel.mcpForMinecraft.client.jobs.JobBounds;
import crkcel.mcpForMinecraft.client.jobs.ResolvedDataOp;
import crkcel.mcpForMinecraft.client.jobs.ResolvedEntityOp;
import crkcel.mcpForMinecraft.client.jobs.ResolvedOp;
import net.minecraft.client.Minecraft;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.nbt.DoubleTag;
import net.minecraft.nbt.FloatTag;
import net.minecraft.nbt.ListTag;
import net.minecraft.nbt.NbtIo;
import net.minecraft.SharedConstants;
import net.minecraft.resources.Identifier;
import net.minecraft.world.level.block.EntityBlock;
import net.minecraft.world.level.block.entity.BlockEntity;
import net.minecraft.world.level.block.entity.BlockEntityType;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.block.state.properties.Property;
import net.minecraft.world.phys.Vec3;
import org.jetbrains.annotations.Nullable;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Writes build jobs as Litematica (投影) .litematic projection files so they can be
 * previewed, pasted or hand-built even where the mod cannot place blocks itself.
 * The format is written with vanilla NBT APIs, so Litematica does not need to be
 * installed; when it is, {@link LitematicaCompat} additionally loads the projection.
 */
public final class LitematicExporter {
    /** Current litematic container layout (see LitematicaSchematic.readFromData). */
    private static final int SCHEMATIC_VERSION = 7;
    private static final int SCHEMATIC_SUB_VERSION = 1;
    /** Region name inside the Regions compound; a single region covers the whole job. */
    private static final String REGION_NAME = "main";
    /** Sparse structures can explode the packed storage; refuse pathological spreads. */
    private static final long MAX_VOLUME = 100_000_000L;
    private static final long MAX_STORAGE_LONGS = 64_000_000L;

    public record ExportResult(
            String name,
            Path file,
            String relativePath,
            long bytes,
            int blocks,
            int nonAir,
            int air,
            int tileEntities,
            int entities,
            int paletteSize,
            BlockPos origin,
            JobBounds bounds,
            int sizeX,
            int sizeY,
            int sizeZ,
            boolean litematicaLoaded,
            boolean projectionLoaded,
            @Nullable String projectionNote,
            List<String> warnings) {
    }

    private LitematicExporter() {
    }

    public static ExportResult export(
            @Nullable Minecraft mc,
            String requestedName,
            boolean autoLoad,
            List<ResolvedOp> ops,
            List<ResolvedDataOp> dataOps,
            List<ResolvedEntityOp> entityOps) throws IOException {
        JobBounds bounds = JobBounds.ofDecor(ops, dataOps, entityOps);
        if (bounds == null) {
            throw new IllegalArgumentException("nothing to export");
        }
        int sizeX = bounds.maxX() - bounds.minX() + 1;
        int sizeY = bounds.maxY() - bounds.minY() + 1;
        int sizeZ = bounds.maxZ() - bounds.minZ() + 1;
        long volume = (long) sizeX * sizeY * sizeZ;
        if (volume > MAX_VOLUME) {
            throw new IllegalArgumentException(
                    "structure is too sparse for a litematic export (" + volume + " cells over "
                            + bounds.minX() + "," + bounds.minY() + "," + bounds.minZ() + ".."
                            + bounds.maxX() + "," + bounds.maxY() + "," + bounds.maxZ()
                            + "); build closer together or export in parts");
        }

        // Palette index 0 is air: the packed storage starts zeroed, and Litematica
        // itself registers air first when it writes schematics.
        LinkedHashMap<BlockState, Integer> palette = new LinkedHashMap<>();
        palette.put(net.minecraft.world.level.block.Blocks.AIR.defaultBlockState(), 0);
        int[] indices = new int[ops.size()];
        for (int i = 0; i < ops.size(); i++) {
            BlockState state = ops.get(i).state();
            int index = palette.computeIfAbsent(state, _ -> palette.size());
            indices[i] = index;
        }
        int bits = Math.max(2, 32 - Integer.numberOfLeadingZeros(palette.size() - 1));
        long maxEntryValue = (1L << bits) - 1L;
        long storageLongs = (volume * bits + 63L) >> 6;
        if (storageLongs > MAX_STORAGE_LONGS) {
            throw new IllegalArgumentException(
                    "packed litematic storage would need " + storageLongs + " longs; reduce the structure spread");
        }
        // Allocate only after the size check: a rejected export must not burn
        // hundreds of MB on the render thread first.
        long[] storage = new long[(int) storageLongs];
        int nonAir = 0;
        int sizeLayer = sizeX * sizeZ;
        for (int i = 0; i < ops.size(); i++) {
            BlockPos pos = ops.get(i).pos();
            int x = pos.getX() - bounds.minX();
            int y = pos.getY() - bounds.minY();
            int z = pos.getZ() - bounds.minZ();
            int index = y * sizeLayer + z * sizeX + x;
            if (indices[i] != 0) {
                nonAir++;
            }
            setAt(storage, bits, maxEntryValue, index, indices[i]);
        }

        List<String> warnings = new ArrayList<>();
        CompoundTag region = new CompoundTag();
        region.put("Position", vecTag(0, 0, 0));
        region.put("Size", vecTag(sizeX, sizeY, sizeZ));
        region.put("BlockStatePalette", paletteNbt(palette));
        region.put("BlockStates", new net.minecraft.nbt.LongArrayTag(storage));
        Map<BlockPos, BlockState> opStates = new HashMap<>();
        for (ResolvedOp op : ops) {
            opStates.put(op.pos(), op.state());
        }
        region.put("TileEntities", tileEntities(mc, dataOps, bounds, opStates, warnings));
        region.put("Entities", entities(entityOps, bounds));

        CompoundTag root = new CompoundTag();
        root.putInt("MinecraftDataVersion", SharedConstants.getCurrentVersion().dataVersion().version());
        root.putInt("Version", SCHEMATIC_VERSION);
        root.putInt("SubVersion", SCHEMATIC_SUB_VERSION);
        CompoundTag metadata = new CompoundTag();
        String name = sanitizeName(requestedName);
        metadata.putString("Name", name);
        metadata.putString("Author", author(mc));
        metadata.putString("Description", "exported by mcp-for-minecraft");
        metadata.putInt("RegionCount", 1);
        metadata.putInt("TotalVolume", (int) volume);
        metadata.putInt("TotalBlocks", nonAir);
        long now = System.currentTimeMillis();
        metadata.putLong("TimeCreated", now);
        metadata.putLong("TimeModified", now);
        metadata.put("EnclosingSize", vecTag(sizeX, sizeY, sizeZ));
        root.put("Metadata", metadata);
        CompoundTag regions = new CompoundTag();
        regions.put(REGION_NAME, region);
        root.put("Regions", regions);

        boolean litematicaLoaded = LitematicaCompat.isLoaded();        Path directory = LitematicaCompat.schematicsDirectory();
        Files.createDirectories(directory);
        Path file = uniqueFile(directory, name);
        NbtIo.writeCompressed(root, file);

        boolean projectionLoaded = false;
        String projectionNote = null;
        if (litematicaLoaded && autoLoad) {
            LitematicaCompat.LoadOutcome outcome =
                    LitematicaCompat.loadProjection(file, name, new BlockPos(bounds.minX(), bounds.minY(), bounds.minZ()));
            projectionLoaded = outcome.loaded();
            if (!outcome.loaded() && outcome.error() != null) {
                projectionNote = outcome.error();
                warnings.add("Litematica projection was not loaded: " + outcome.error());
            }
        } else if (litematicaLoaded) {
            projectionNote = "autoLoad disabled";
        } else {
            projectionNote = "Litematica is not installed";
        }

        return new ExportResult(
                file.getFileName().toString().replace(".litematic", ""),
                file,
                file.toString(),
                Files.size(file),
                ops.size(),
                nonAir,
                ops.size() - nonAir,
                dataOps.size(),
                entityOps.size(),
                palette.size(),
                new BlockPos(bounds.minX(), bounds.minY(), bounds.minZ()),
                bounds,
                sizeX,
                sizeY,
                sizeZ,
                litematicaLoaded,
                projectionLoaded,
                projectionNote,
                List.copyOf(warnings));
    }

    /** Mirrors LitematicaBitArray.setAt: entries may span two longs. */
    private static void setAt(long[] storage, int bits, long maxEntryValue, int index, int value) {
        long startOffset = (long) index * bits;
        int startArrIndex = (int) (startOffset >> 6);
        int endArrIndex = (int) (((long) index + 1L) * bits - 1L >> 6);
        int startBitOffset = (int) (startOffset & 0x3F);
        long masked = value & maxEntryValue;
        storage[startArrIndex] = storage[startArrIndex] & ~(maxEntryValue << startBitOffset) | masked << startBitOffset;
        if (startArrIndex != endArrIndex) {
            int endOffset = 64 - startBitOffset;
            int spill = bits - endOffset;
            storage[endArrIndex] = storage[endArrIndex] >>> spill << spill | masked >>> endOffset;
        }
    }

    private static ListTag paletteNbt(LinkedHashMap<BlockState, Integer> palette) {
        ListTag list = new ListTag();
        List<Map.Entry<BlockState, Integer>> entries = new ArrayList<>(palette.entrySet());
        entries.sort(Map.Entry.comparingByValue());
        for (Map.Entry<BlockState, Integer> entry : entries) {
            CompoundTag tag = new CompoundTag();
            Identifier id = BuiltInRegistries.BLOCK.getKey(entry.getKey().getBlock());
            tag.putString("Name", id.toString());
            List<Property<?>> properties = new ArrayList<>(entry.getKey().getProperties());
            if (!properties.isEmpty()) {
                properties.sort(Comparator.comparing(Property::getName));
                CompoundTag propertyTag = new CompoundTag();
                for (Property<?> property : properties) {
                    propertyTag.putString(property.getName(), propertyName(entry.getKey(), property));
                }
                tag.put("Properties", propertyTag);
            }
            list.add(tag);
        }
        return list;
    }

    @SuppressWarnings({"rawtypes", "unchecked"})
    private static String propertyName(BlockState state, Property<?> property) {
        return ((Property) property).getName(state.getValue((Property) property));
    }

    private static ListTag tileEntities(
            Minecraft mc,
            List<ResolvedDataOp> dataOps,
            JobBounds bounds,
            Map<BlockPos, BlockState> opStates,
            List<String> warnings) {
        ListTag list = new ListTag();
        int dropped = 0;
        for (ResolvedDataOp op : dataOps) {
            String id = blockEntityId(mc, op.pos(), opStates.get(op.pos()));
            if (id == null) {
                dropped++;
                continue;
            }
            CompoundTag tag = op.nbt().copy();
            tag.putInt("x", op.pos().getX() - bounds.minX());
            tag.putInt("y", op.pos().getY() - bounds.minY());
            tag.putInt("z", op.pos().getZ() - bounds.minZ());
            tag.putString("id", id);
            list.add(tag);
        }
        if (dropped > 0) {
            warnings.add(dropped + " block-entity op(s) were dropped: their block does not have a block entity");
        }
        return list;
    }

    /** Resolves the block entity type id from the job's own block, or the loaded world as a fallback. */
    private static @Nullable String blockEntityId(@Nullable Minecraft mc, BlockPos pos, @Nullable BlockState state) {
        BlockEntity sample = null;
        if (state != null && state.getBlock() instanceof EntityBlock entityBlock) {
            sample = entityBlock.newBlockEntity(pos, state);
        } else if (mc != null && mc.level != null) {
            sample = mc.level.getBlockEntity(pos);
        }
        if (sample == null) {
            return null;
        }
        BlockEntityType<?> type = sample.getType();
        Identifier id = BuiltInRegistries.BLOCK_ENTITY_TYPE.getKey(type);
        return id == null ? null : id.toString();
    }

    private static ListTag entities(List<ResolvedEntityOp> entityOps, JobBounds bounds) {
        ListTag list = new ListTag();
        for (ResolvedEntityOp op : entityOps) {
            CompoundTag tag = op.nbt().copy();
            tag.putString("id", op.typeId());
            Vec3 spawn = spawnPosition(op).subtract(
                    new Vec3(bounds.minX(), bounds.minY(), bounds.minZ()));
            ListTag position = new ListTag();
            position.add(DoubleTag.valueOf(spawn.x()));
            position.add(DoubleTag.valueOf(spawn.y()));
            position.add(DoubleTag.valueOf(spawn.z()));
            tag.put("Pos", position);
            ListTag rotation = new ListTag();
            rotation.add(FloatTag.valueOf(op.yaw()));
            rotation.add(FloatTag.valueOf(op.pitch()));
            tag.put("Rotation", rotation);
            if (op.facing() != null
                    && ("minecraft:item_frame".equals(op.typeId())
                    || "minecraft:glow_item_frame".equals(op.typeId()))) {
                tag.putByte("Facing", (byte) op.facing().get3DDataValue());
            }
            list.add(tag);
        }
        return list;
    }

    private static Vec3 spawnPosition(ResolvedEntityOp op) {
        BlockPos pos = op.pos();
        if ("minecraft:armor_stand".equals(op.typeId())) {
            return new Vec3(pos.getX() + 0.5, pos.getY(), pos.getZ() + 0.5);
        }
        return new Vec3(pos.getX() + 0.5, pos.getY() + 0.5, pos.getZ() + 0.5);
    }

    private static CompoundTag vecTag(int x, int y, int z) {
        CompoundTag tag = new CompoundTag();
        tag.putInt("x", x);
        tag.putInt("y", y);
        tag.putInt("z", z);
        return tag;
    }

    private static String author(@Nullable Minecraft mc) {
        return mc != null ? mc.getUser().getName() : "mcp-for-minecraft";
    }

    private static String sanitizeName(String requested) {
        String cleaned = requested == null ? "" : requested.replaceAll("[^A-Za-z0-9._-]+", "_");
        if (cleaned.isBlank() || ".".equals(cleaned) || "..".equals(cleaned)) {
            cleaned = "mcp-export";
        }
        if (cleaned.length() > 100) {
            cleaned = cleaned.substring(0, 100);
        }
        return cleaned;
    }

    private static Path uniqueFile(Path directory, String name) {
        Path direct = directory.resolve(name + ".litematic");
        if (!Files.exists(direct)) {
            return direct;
        }
        for (int attempt = 2; attempt < 1000; attempt++) {
            Path candidate = directory.resolve(name + "-" + attempt + ".litematic");
            if (!Files.exists(candidate)) {
                return candidate;
            }
        }
        return directory.resolve(name + "-" + System.currentTimeMillis() + ".litematic");
    }
}
