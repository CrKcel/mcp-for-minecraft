package crkcel.mcpForMinecraft.client.jobs.placement;

import crkcel.mcpForMinecraft.client.jobs.ResolvedDataOp;
import crkcel.mcpForMinecraft.client.jobs.ResolvedEntityOp;
import crkcel.mcpForMinecraft.client.jobs.ResolvedOp;
import crkcel.mcpForMinecraft.client.jobs.SkipReason;
import crkcel.mcpForMinecraft.client.util.Blocks;
import net.minecraft.client.Minecraft;
import net.minecraft.client.multiplayer.ClientPacketListener;
import net.minecraft.core.BlockPos;
import net.minecraft.world.level.block.state.BlockState;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Consumer;

/** Uses /setblock and /fill; requires command permission (op level >= 2). */
public final class CommandFillStrategy implements PlacementStrategy {
    private final Minecraft mc;

    public CommandFillStrategy(Minecraft mc) {
        this.mc = mc;
    }

    @Override
    public String id() {
        return "command";
    }

    @Override
    public int opsPerTick() {
        return 256;
    }

    @Override
    public int decorPerTick() {
        return 32;
    }

    @Override
    public void applyEntities(List<ResolvedEntityOp> batch, Consumer<BatchResult> done) {
        done.accept(new BatchResult(
                batch.size(),
                "entity decorations require singleplayer (direct strategy)",
                0,
                Map.of(SkipReason.ENTITY_UNSUPPORTED_COMMAND, batch.size()),
                List.of()));
    }

    @Override
    public void applyData(List<ResolvedDataOp> batch, Consumer<BatchResult> done) {
        ClientPacketListener connection = mc.getConnection();
        if (connection == null) {
            done.accept(new BatchResult(
                    batch.size(),
                    "not connected",
                    0,
                    Map.of(SkipReason.NOT_IN_WORLD, batch.size()),
                    List.of()));
            return;
        }
        for (ResolvedDataOp op : batch) {
            connection.sendCommand(
                    "data merge block " + op.pos().getX() + " " + op.pos().getY() + " "
                            + op.pos().getZ() + " " + op.nbt());
        }
        done.accept(new BatchResult(0, null, batch.size(), Map.of(), List.of()));
    }

    @Override
    public void execute(List<ResolvedOp> batch, Consumer<BatchResult> done) {
        ClientPacketListener connection = mc.getConnection();
        if (connection == null) {
            done.accept(new BatchResult(
                    batch.size(),
                    "not connected",
                    0,
                    Map.of(SkipReason.NOT_IN_WORLD, batch.size()),
                    List.of()));
            return;
        }
        for (Box box : planBoxes(batch)) {
            String block = Blocks.stringify(box.state());
            long volume = (long) (box.x2() - box.x1() + 1)
                    * (box.y2() - box.y1() + 1)
                    * (box.z2() - box.z1() + 1);
            if (volume == 1) {
                connection.sendCommand(
                        "setblock " + box.x1() + " " + box.y1() + " " + box.z1() + " " + block);
            } else {
                connection.sendCommand(
                        "fill " + box.x1() + " " + box.y1() + " " + box.z1()
                                + " " + box.x2() + " " + box.y2() + " " + box.z2() + " " + block);
            }
        }
        done.accept(new BatchResult(0, null, batch.size(), Map.of(), List.of()));
    }

    /** Merges same-state runs into the largest axis-aligned boxes the greedy scan finds. */
    static List<Box> planBoxes(List<ResolvedOp> batch) {
        List<ResolvedOp> sorted = new ArrayList<>(batch);
        sorted.sort(Comparator.comparingInt((ResolvedOp op) -> op.pos().getY())
                .thenComparingInt(op -> op.pos().getX())
                .thenComparingInt(op -> op.pos().getZ()));
        Map<Long, ResolvedOp> byPos = new HashMap<>();
        for (ResolvedOp op : sorted) {
            byPos.put(op.pos().asLong(), op);
        }
        Set<Long> visited = new HashSet<>();
        List<Box> boxes = new ArrayList<>();
        for (ResolvedOp start : sorted) {
            long startKey = start.pos().asLong();
            if (visited.contains(startKey)) {
                continue;
            }
            int x1 = start.pos().getX();
            int y1 = start.pos().getY();
            int z1 = start.pos().getZ();
            int x2 = x1;
            int y2 = y1;
            int z2 = z1;
            BlockState state = start.state();

            while (same(byPos, x2 + 1, y1, z1, state)) {
                x2++;
            }
            while (rowMatches(byPos, x1, x2, y1, z2 + 1, state)) {
                z2++;
            }
            while (rowMatches(byPos, x1, x2, y2 + 1, z1, z2, state)) {
                y2++;
            }
            for (int y = y1; y <= y2; y++) {
                for (int x = x1; x <= x2; x++) {
                    for (int z = z1; z <= z2; z++) {
                        visited.add(BlockPos.asLong(x, y, z));
                    }
                }
            }
            boxes.add(new Box(x1, y1, z1, x2, y2, z2, state));
        }
        return boxes;
    }

    private static boolean same(Map<Long, ResolvedOp> byPos, int x, int y, int z, BlockState state) {
        ResolvedOp op = byPos.get(BlockPos.asLong(x, y, z));
        return op != null && op.state().equals(state);
    }

    private static boolean rowMatches(
            Map<Long, ResolvedOp> byPos,
            int x1,
            int x2,
            int y,
            int z,
            BlockState state) {
        for (int x = x1; x <= x2; x++) {
            if (!same(byPos, x, y, z, state)) {
                return false;
            }
        }
        return true;
    }

    private static boolean rowMatches(
            Map<Long, ResolvedOp> byPos,
            int x1,
            int x2,
            int y,
            int z1,
            int z2,
            BlockState state) {
        for (int z = z1; z <= z2; z++) {
            if (!rowMatches(byPos, x1, x2, y, z, state)) {
                return false;
            }
        }
        return true;
    }

    record Box(int x1, int y1, int z1, int x2, int y2, int z2, BlockState state) {
    }
}
