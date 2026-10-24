package crkcel.mcpForMinecraft.client.jobs.placement;

import crkcel.mcpForMinecraft.client.jobs.BeSnapshot;
import crkcel.mcpForMinecraft.client.jobs.BlockSnapshot;
import crkcel.mcpForMinecraft.client.jobs.ResolvedDataOp;
import crkcel.mcpForMinecraft.client.jobs.ResolvedEntityOp;
import crkcel.mcpForMinecraft.client.jobs.ResolvedOp;
import crkcel.mcpForMinecraft.client.jobs.SkipReason;
import crkcel.mcpForMinecraft.client.jobs.SkipStats;
import net.minecraft.client.Minecraft;
import net.minecraft.client.server.IntegratedServer;
import net.minecraft.core.BlockPos;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.nbt.DoubleTag;
import net.minecraft.nbt.FloatTag;
import net.minecraft.nbt.ListTag;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.util.ProblemReporter;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.entity.EntitySpawnRequest;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.level.block.EntityBlock;
import net.minecraft.world.level.block.entity.BlockEntity;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.storage.TagValueInput;
import net.minecraft.world.phys.Vec3;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;

/** Edits the integrated server directly; only usable in singleplayer. */
public final class DirectWorldStrategy implements PlacementStrategy {
    private static final int UPDATE_FLAGS = 3;
    /** Setblocks processed per server task; several tasks run per client-tick batch. */
    private static final int SLICE_OPS = 1024;
    /** Yield back to the server tick loop once a slice exceeds this budget (nanos). */
    private static final long SLICE_BUDGET_NS = 5_000_000L;

    private final Minecraft mc;

    public DirectWorldStrategy(Minecraft mc) {
        this.mc = mc;
    }

    @Override
    public String id() {
        return "direct";
    }

    @Override
    public int opsPerTick() {
        return 8192;
    }

    @Override
    public void execute(List<ResolvedOp> batch, Consumer<BatchResult> done) {
        IntegratedServer server = mc.getSingleplayerServer();
        if (server == null || mc.level == null) {
            done.accept(serverUnavailable(batch.size()));
            return;
        }
        ServerLevel level = server.getLevel(mc.level.dimension());
        if (level == null) {
            done.accept(serverUnavailable(batch.size()));
            return;
        }
        List<ResolvedOp> copy = List.copyOf(batch);
        server.execute(() -> {
            SkipStats stats = new SkipStats();
            List<BeSnapshot> beSnapshots = new ArrayList<>();
            List<BlockSnapshot> blockSnapshots = new ArrayList<>();
            // try/finally guarantee: if the server is shutting down or the loop
            // throws, `done` must still fire or the job executor wedges forever
            // (busy + pause guard leaked).
            executeSlices(server, level, copy, 0, stats, beSnapshots, blockSnapshots, done);
        });
    }

    private void executeSlices(
            IntegratedServer server,
            ServerLevel level,
            List<ResolvedOp> copy,
            int from,
            SkipStats stats,
            List<BeSnapshot> beSnapshots,
            List<BlockSnapshot> blockSnapshots,
            Consumer<BatchResult> done) {
        int to = Math.min(from + SLICE_OPS, copy.size());
        long sliceStart = System.nanoTime();
        try {
            for (int i = from; i < to; i++) {
                ResolvedOp op = copy.get(i);
                BlockState previous = level.getBlockState(op.pos());
                blockSnapshots.add(new BlockSnapshot(op.pos().immutable(), previous));
                if (previous.getBlock() instanceof EntityBlock) {
                    BlockEntity blockEntity = level.getBlockEntity(op.pos());
                    if (blockEntity != null) {
                        try {
                            beSnapshots.add(new BeSnapshot(
                                    op.pos(),
                                    blockEntity.saveWithFullMetadata(level.registryAccess())));
                        } catch (RuntimeException ignored) {
                            // best-effort snapshot
                        }
                    }
                }
                if (level.setBlock(op.pos(), op.state(), UPDATE_FLAGS)) {
                    continue;
                }
                String reason;
                String detail;
                if (!level.isInValidBounds(op.pos())) {
                    reason = SkipReason.OUT_OF_WORLD;
                    detail = "outside world bounds";
                } else if (level.getBlockState(op.pos()) == op.state()) {
                    reason = SkipReason.NOOP;
                    detail = "already target state";
                } else {
                    reason = SkipReason.REJECTED;
                    detail = "setBlock returned false";
                }
                stats.add(reason, op, detail);
            }
        } catch (Throwable e) {
            int unattempted = copy.size() - to;
            mc.execute(() -> done.accept(new BatchResult(
                    stats.total() + unattempted,
                    "server-side placement failed: " + describe(e),
                    0,
                    stats.counts(),
                    stats.samples())));
            return;
        }
        if (to < copy.size()) {
            if (System.nanoTime() - sliceStart > SLICE_BUDGET_NS) {
                // Hand the remaining work back to the server queue so one huge
                // batch cannot stall the integrated server tick.
                server.execute(() -> executeSlices(
                        server, level, copy, to, stats, beSnapshots, blockSnapshots, done));
            } else {
                executeSlices(server, level, copy, to, stats, beSnapshots, blockSnapshots, done);
            }
            return;
        }
        List<BeSnapshot> snapshots = List.copyOf(beSnapshots);
        List<BlockSnapshot> previousBlocks = List.copyOf(blockSnapshots);
        mc.execute(() -> done.accept(new BatchResult(
                stats.total(),
                null,
                0,
                stats.counts(),
                stats.samples(),
                List.of(),
                snapshots,
                previousBlocks)));
    }

    @Override
    public void applyData(List<ResolvedDataOp> batch, Consumer<BatchResult> done) {
        IntegratedServer server = mc.getSingleplayerServer();
        if (server == null || mc.level == null) {
            done.accept(serverUnavailable(batch.size()));
            return;
        }
        ServerLevel level = server.getLevel(mc.level.dimension());
        if (level == null) {
            done.accept(serverUnavailable(batch.size()));
            return;
        }
        List<ResolvedDataOp> copy = List.copyOf(batch);
        server.execute(() -> {
            SkipStats stats = new SkipStats();
            List<BeSnapshot> beSnapshots = new ArrayList<>();
            for (ResolvedDataOp op : copy) {
                if (!level.isInValidBounds(op.pos())) {
                    stats.addDecor(SkipReason.OUT_OF_WORLD, op.pos(), "outside world bounds");
                    continue;
                }
                BlockEntity blockEntity = level.getBlockEntity(op.pos());
                if (blockEntity == null) {
                    stats.addDecor(SkipReason.NO_BLOCK_ENTITY, op.pos(), "no block entity at this position");
                    continue;
                }
                try {
                    beSnapshots.add(new BeSnapshot(
                            op.pos(),
                            blockEntity.saveWithFullMetadata(level.registryAccess())));
                    blockEntity.loadWithComponents(TagValueInput.create(
                            ProblemReporter.DISCARDING,
                            level.registryAccess(),
                            op.nbt().copy()));
                    blockEntity.setChanged();
                    BlockState state = blockEntity.getBlockState();
                    level.sendBlockUpdated(op.pos(), state, state, UPDATE_FLAGS);
                } catch (RuntimeException e) {
                    stats.addDecor(SkipReason.NBT_INVALID, op.pos(), describe(e));
                }
            }
            List<BeSnapshot> snapshots = List.copyOf(beSnapshots);
            mc.execute(() -> done.accept(new BatchResult(
                    stats.total(),
                    null,
                    0,
                    stats.counts(),
                    stats.samples(),
                    List.of(),
                    snapshots)));
        });
    }

    @Override
    public void applyEntities(List<ResolvedEntityOp> batch, Consumer<BatchResult> done) {
        IntegratedServer server = mc.getSingleplayerServer();
        if (server == null || mc.level == null) {
            done.accept(serverUnavailable(batch.size()));
            return;
        }
        ServerLevel level = server.getLevel(mc.level.dimension());
        if (level == null) {
            done.accept(serverUnavailable(batch.size()));
            return;
        }
        List<ResolvedEntityOp> copy = List.copyOf(batch);
        server.execute(() -> {
            SkipStats stats = new SkipStats();
            List<UUID> spawned = new ArrayList<>();
            for (ResolvedEntityOp op : copy) {
                if (!level.isInValidBounds(op.pos())) {
                    stats.addDecor(SkipReason.OUT_OF_WORLD, op.pos(), "outside world bounds");
                    continue;
                }
                try {
                    CompoundTag tag = op.nbt().copy();
                    tag.putString("id", op.typeId());
                    Vec3 spawn = spawnPosition(op);
                    tag.put("Pos", doubleList(spawn.x(), spawn.y(), spawn.z()));
                    tag.put("Rotation", floatList(op.yaw(), op.pitch()));
                    if (op.facing() != null
                            && ("minecraft:item_frame".equals(op.typeId())
                            || "minecraft:glow_item_frame".equals(op.typeId()))) {
                        tag.putByte("Facing", (byte) op.facing().get3DDataValue());
                    }
                    // Paintings store a legacy 2D facing byte; keep that in raw NBT until verified.
                    Entity entity = EntityType.loadEntityRecursive(
                            tag,
                            level,
                            new EntitySpawnRequest(EntitySpawnReason.COMMAND, false),
                            loaded -> loaded);
                    if (entity == null) {
                        stats.addDecor(SkipReason.INVALID_ENTITY, op.pos(), "entity NBT did not create an entity");
                        continue;
                    }
                    if (!level.addFreshEntity(entity)) {
                        stats.addDecor(SkipReason.REJECTED, op.pos(), "addFreshEntity returned false");
                        continue;
                    }
                    spawned.add(entity.getUUID());
                } catch (RuntimeException e) {
                    stats.addDecor(SkipReason.INVALID_ENTITY, op.pos(), describe(e));
                }
            }
            List<UUID> spawnedCopy = List.copyOf(spawned);
            mc.execute(() -> done.accept(new BatchResult(
                    stats.total(),
                    null,
                    0,
                    stats.counts(),
                    stats.samples(),
                    spawnedCopy,
                    List.of())));
        });
    }

    @Override
    public void removeEntities(List<UUID> batch, Consumer<BatchResult> done) {
        IntegratedServer server = mc.getSingleplayerServer();
        if (server == null || mc.level == null) {
            done.accept(serverUnavailable(batch.size()));
            return;
        }
        ServerLevel level = server.getLevel(mc.level.dimension());
        if (level == null) {
            done.accept(serverUnavailable(batch.size()));
            return;
        }
        List<UUID> copy = List.copyOf(batch);
        server.execute(() -> {
            SkipStats stats = new SkipStats();
            for (UUID uuid : copy) {
                Entity entity = level.getEntity(uuid);
                if (entity == null) {
                    stats.addDecor(SkipReason.NOOP, BlockPos.ZERO, "entity no longer exists");
                    continue;
                }
                entity.discard();
            }
            mc.execute(() -> done.accept(stats.toBatchResult(null)));
        });
    }

    private static BatchResult serverUnavailable(int size) {
        return new BatchResult(
                size,
                "server level unavailable",
                0,
                Map.of(SkipReason.NOT_IN_WORLD, size),
                List.of());
    }

    private static Vec3 spawnPosition(ResolvedEntityOp op) {
        BlockPos pos = op.pos();
        if ("minecraft:armor_stand".equals(op.typeId())) {
            return new Vec3(pos.getX() + 0.5, pos.getY(), pos.getZ() + 0.5);
        }
        return new Vec3(pos.getX() + 0.5, pos.getY() + 0.5, pos.getZ() + 0.5);
    }

    private static ListTag doubleList(double x, double y, double z) {
        ListTag list = new ListTag();
        list.add(DoubleTag.valueOf(x));
        list.add(DoubleTag.valueOf(y));
        list.add(DoubleTag.valueOf(z));
        return list;
    }

    private static ListTag floatList(float x, float y) {
        ListTag list = new ListTag();
        list.add(FloatTag.valueOf(x));
        list.add(FloatTag.valueOf(y));
        return list;
    }

    private static String describe(Throwable error) {
        return error.getMessage() == null ? error.getClass().getSimpleName() : error.getMessage();
    }
}
