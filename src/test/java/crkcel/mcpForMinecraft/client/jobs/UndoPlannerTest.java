package crkcel.mcpForMinecraft.client.jobs;

import crkcel.mcpForMinecraft.client.testutil.GameBootstrap;
import net.minecraft.core.BlockPos;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.state.BlockState;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

import java.util.HashSet;
import java.util.List;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertSame;

class UndoPlannerTest {
    private static final BlockState AIR = Blocks.AIR.defaultBlockState();
    private static final BlockState STONE = Blocks.STONE.defaultBlockState();

    @BeforeAll
    static void bootstrap() {
        GameBootstrap.ensure();
    }

    private static UndoJournal.Entry entry(int x, int y, int z, BlockState state) {
        return new UndoJournal.Entry(new BlockPos(x, y, z), state);
    }

    private static List<BlockPos> positions(List<ResolvedOp> ops) {
        return ops.stream().map(ResolvedOp::pos).toList();
    }

    @Test
    void removalsRunBeforeRestores() {
        List<ResolvedOp> plan = UndoPlanner.plan(
                List.of(entry(0, 0, 0, STONE), entry(0, 5, 0, AIR), entry(0, 10, 0, STONE)),
                pos -> false);
        assertEquals(List.of(
                new BlockPos(0, 5, 0),
                new BlockPos(0, 0, 0),
                new BlockPos(0, 10, 0)), positions(plan));
    }

    @Test
    void removalsGoTopDown() {
        List<ResolvedOp> plan = UndoPlanner.plan(
                List.of(entry(0, 1, 0, AIR), entry(0, 7, 0, AIR), entry(0, 4, 0, AIR)),
                pos -> false);
        assertEquals(List.of(
                new BlockPos(0, 7, 0),
                new BlockPos(0, 4, 0),
                new BlockPos(0, 1, 0)), positions(plan));
    }

    @Test
    void blockEntitiesAreRemovedFirstWithinTheSameLayer() {
        Set<BlockPos> entityBlocks = new HashSet<>();
        entityBlocks.add(new BlockPos(1, 2, 0));
        List<ResolvedOp> plan = UndoPlanner.plan(
                List.of(entry(0, 2, 0, AIR), entry(1, 2, 0, AIR)),
                entityBlocks::contains);
        assertEquals(List.of(
                new BlockPos(1, 2, 0),
                new BlockPos(0, 2, 0)), positions(plan));
    }

    @Test
    void restoresGoBottomUp() {
        List<ResolvedOp> plan = UndoPlanner.plan(
                List.of(entry(0, 7, 0, STONE), entry(0, 1, 0, STONE), entry(0, 4, 0, STONE)),
                pos -> false);
        assertEquals(List.of(
                new BlockPos(0, 1, 0),
                new BlockPos(0, 4, 0),
                new BlockPos(0, 7, 0)), positions(plan));
    }

    @Test
    void equalHeightFallsBackToXThenZ() {
        List<ResolvedOp> plan = UndoPlanner.plan(
                List.of(entry(1, 0, 2, STONE), entry(0, 0, 2, STONE), entry(0, 0, 1, STONE)),
                pos -> false);
        assertEquals(List.of(
                new BlockPos(0, 0, 1),
                new BlockPos(0, 0, 2),
                new BlockPos(1, 0, 2)), positions(plan));
    }

    @Test
    void planPreservesStates() {
        List<ResolvedOp> plan = UndoPlanner.plan(List.of(entry(0, 0, 0, AIR)), pos -> false);
        assertSame(AIR, plan.get(0).state());
        assertEquals(1, plan.size());
    }

    @Test
    void emptyPlanStaysEmpty() {
        assertEquals(List.of(), UndoPlanner.plan(List.of(), pos -> false));
    }
}
