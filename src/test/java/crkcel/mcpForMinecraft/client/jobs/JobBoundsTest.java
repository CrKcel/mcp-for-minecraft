package crkcel.mcpForMinecraft.client.jobs;

import com.google.gson.JsonObject;
import net.minecraft.core.BlockPos;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.world.phys.AABB;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

class JobBoundsTest {
    private static UndoJournal.Entry entry(int x, int y, int z) {
        return new UndoJournal.Entry(new BlockPos(x, y, z), null);
    }

    @Test
    void emptyInputsProduceNullBounds() {
        assertNull(JobBounds.ofEntries(List.of(), List.of()));
        assertNull(JobBounds.ofDecor(List.of(), List.of(), List.of()));
    }

    @Test
    void entryBoundsIncludeBlockEntitySnapshots() {
        JobBounds bounds = JobBounds.ofEntries(
                List.of(entry(1, 2, 3), entry(-1, 5, 0)),
                List.of(new BeSnapshot(new BlockPos(9, -2, 4), new CompoundTag())));
        assertEquals(new JobBounds(-1, -2, 0, 9, 5, 4), bounds);
    }

    @Test
    void decorBoundsIncludeBlocksDataOpsAndEntities() {
        List<ResolvedOp> ops = List.of(new ResolvedOp(new BlockPos(0, 0, 0), null));
        List<ResolvedDataOp> dataOps = List.of(new ResolvedDataOp(new BlockPos(10, 1, 1), new CompoundTag()));
        List<ResolvedEntityOp> entityOps = List.of(new ResolvedEntityOp(
                "minecraft:painting", null, new BlockPos(-5, 3, 8), 0f, 0f, null, new CompoundTag()));

        JobBounds bounds = JobBounds.ofDecor(ops, dataOps, entityOps);
        assertEquals(new JobBounds(-5, 0, 0, 10, 3, 8), bounds);
    }

    @Test
    void toJsonExposesAllSixCoordinates() {
        JsonObject json = new JobBounds(1, 2, 3, 4, 5, 6).toJson();
        assertEquals(1, json.get("minX").getAsInt());
        assertEquals(2, json.get("minY").getAsInt());
        assertEquals(3, json.get("minZ").getAsInt());
        assertEquals(4, json.get("maxX").getAsInt());
        assertEquals(5, json.get("maxY").getAsInt());
        assertEquals(6, json.get("maxZ").getAsInt());
    }

    @Test
    void toAabbEncapsulatesFullBlocks() {
        AABB box = new JobBounds(0, 0, 0, 1, 1, 1).toAabb();
        assertEquals(0.0, box.minX);
        assertEquals(0.0, box.minY);
        assertEquals(0.0, box.minZ);
        assertEquals(2.0, box.maxX);
        assertEquals(2.0, box.maxY);
        assertEquals(2.0, box.maxZ);
    }
}
