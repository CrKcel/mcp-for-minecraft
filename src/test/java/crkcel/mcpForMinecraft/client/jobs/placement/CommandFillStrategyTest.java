package crkcel.mcpForMinecraft.client.jobs.placement;

import crkcel.mcpForMinecraft.client.jobs.ResolvedOp;
import crkcel.mcpForMinecraft.client.testutil.GameBootstrap;
import net.minecraft.core.BlockPos;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.state.BlockState;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertSame;

class CommandFillStrategyTest {
    private static final BlockState STONE = Blocks.STONE.defaultBlockState();
    private static final BlockState AIR = Blocks.AIR.defaultBlockState();

    @BeforeAll
    static void bootstrap() {
        GameBootstrap.ensure();
    }

    private static ResolvedOp op(int x, int y, int z, BlockState state) {
        return new ResolvedOp(new BlockPos(x, y, z), state);
    }

    private static long volume(CommandFillStrategy.Box box) {
        return (long) (box.x2() - box.x1() + 1)
                * (box.y2() - box.y1() + 1)
                * (box.z2() - box.z1() + 1);
    }

    @Test
    void singleBlockStaysASingleBox() {
        List<CommandFillStrategy.Box> boxes =
                CommandFillStrategy.planBoxes(List.of(op(1, 2, 3, STONE)));
        assertEquals(1, boxes.size());
        CommandFillStrategy.Box box = boxes.getFirst();
        assertEquals(1, box.x1());
        assertEquals(2, box.y1());
        assertEquals(3, box.z1());
        assertEquals(1, box.x2());
        assertEquals(2, box.y2());
        assertEquals(3, box.z2());
        assertSame(STONE, box.state());
        assertEquals(1, volume(box));
    }

    @Test
    void mergesRunsAlongAnAxis() {
        List<CommandFillStrategy.Box> xRun = CommandFillStrategy.planBoxes(List.of(
                op(0, 0, 0, STONE), op(1, 0, 0, STONE), op(2, 0, 0, STONE)));
        assertEquals(1, xRun.size());
        assertEquals(0, xRun.getFirst().x1());
        assertEquals(2, xRun.getFirst().x2());
        assertEquals(3, volume(xRun.getFirst()));

        List<CommandFillStrategy.Box> zRun = CommandFillStrategy.planBoxes(List.of(
                op(4, 1, 0, STONE), op(4, 1, 1, STONE)));
        assertEquals(1, zRun.size());
        assertEquals(0, zRun.getFirst().z1());
        assertEquals(1, zRun.getFirst().z2());
    }

    @Test
    void mergesIntoPlanesAndCubes() {
        List<ResolvedOp> plane = new ArrayList<>();
        for (int x = 0; x < 3; x++) {
            for (int z = 0; z < 2; z++) {
                plane.add(op(x, 0, z, STONE));
            }
        }
        List<CommandFillStrategy.Box> planeBoxes = CommandFillStrategy.planBoxes(plane);
        assertEquals(1, planeBoxes.size());
        assertEquals(6, volume(planeBoxes.getFirst()));
        assertEquals(2, planeBoxes.getFirst().x2());
        assertEquals(1, planeBoxes.getFirst().z2());

        List<ResolvedOp> cube = new ArrayList<>();
        for (int y = 0; y < 2; y++) {
            for (int x = 0; x < 2; x++) {
                for (int z = 0; z < 2; z++) {
                    cube.add(op(x, y, z, STONE));
                }
            }
        }
        List<CommandFillStrategy.Box> cubeBoxes = CommandFillStrategy.planBoxes(cube);
        assertEquals(1, cubeBoxes.size());
        assertEquals(8, volume(cubeBoxes.getFirst()));
    }

    @Test
    void differentStatesNeverShareABox() {
        List<CommandFillStrategy.Box> boxes = CommandFillStrategy.planBoxes(List.of(
                op(0, 0, 0, STONE), op(1, 0, 0, AIR), op(2, 0, 0, STONE)));
        assertEquals(3, boxes.size());
        assertEquals(3, boxes.stream().mapToLong(CommandFillStrategyTest::volume).sum());
    }

    @Test
    void nonRectangularRunsSplitIntoMultipleBoxes() {
        List<CommandFillStrategy.Box> boxes = CommandFillStrategy.planBoxes(List.of(
                op(0, 0, 0, STONE), op(1, 0, 0, STONE), op(2, 0, 0, STONE), op(0, 0, 1, STONE)));
        assertEquals(2, boxes.size());
        assertEquals(4, boxes.stream().mapToLong(CommandFillStrategyTest::volume).sum());
    }

    @Test
    void mergeCoversEveryOpExactlyOnce() {
        List<ResolvedOp> ops = List.of(
                op(0, 0, 0, STONE), op(1, 0, 0, STONE),
                op(0, 0, 1, STONE), op(1, 0, 1, STONE),
                op(5, 0, 5, STONE), op(6, 0, 5, STONE),
                op(9, 9, 9, AIR));
        List<CommandFillStrategy.Box> boxes = CommandFillStrategy.planBoxes(ops);
        assertEquals(ops.size(), boxes.stream().mapToLong(CommandFillStrategyTest::volume).sum());
    }
}
