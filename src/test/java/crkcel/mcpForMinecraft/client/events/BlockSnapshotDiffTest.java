package crkcel.mcpForMinecraft.client.events;

import org.junit.jupiter.api.Test;

import java.util.HashMap;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

class BlockSnapshotDiffTest {
    private static Map<BlockSnapshotDiff.Pos, String> snapshot(Object... entries) {
        Map<BlockSnapshotDiff.Pos, String> map = new HashMap<>();
        for (int i = 0; i < entries.length; i += 4) {
            map.put(new BlockSnapshotDiff.Pos((int) entries[i], (int) entries[i + 1], (int) entries[i + 2]),
                    (String) entries[i + 3]);
        }
        return map;
    }

    @Test
    void identicalSnapshotsProduceNoChanges() {
        Map<BlockSnapshotDiff.Pos, String> first = snapshot(0, 0, 0, "minecraft:stone", 1, 0, 0, "minecraft:dirt");
        Map<BlockSnapshotDiff.Pos, String> second = snapshot(0, 0, 0, "minecraft:stone", 1, 0, 0, "minecraft:dirt");
        BlockSnapshotDiff.Result result = BlockSnapshotDiff.diff(first, second);
        assertEquals(0, result.changeCount());
        assertTrue(result.changes().isEmpty());
        assertFalse(result.truncated());
    }

    @Test
    void addedRemovedAndChangedBlocksAreReported() {
        Map<BlockSnapshotDiff.Pos, String> before = snapshot(
                0, 0, 0, "minecraft:stone",
                1, 0, 0, "minecraft:dirt");
        Map<BlockSnapshotDiff.Pos, String> after = snapshot(
                0, 0, 0, "minecraft:oak_planks",
                2, 0, 0, "minecraft:glass");
        BlockSnapshotDiff.Result result = BlockSnapshotDiff.diff(before, after);
        assertEquals(3, result.changeCount());
        // Position (1,0,0) was removed, (2,0,0) added, (0,0,0) changed.
        BlockSnapshotDiff.Change removed = result.changes().stream()
                .filter(change -> change.x() == 1).findFirst().orElseThrow();
        assertEquals("minecraft:dirt", removed.before());
        assertNull(removed.after());
        BlockSnapshotDiff.Change added = result.changes().stream()
                .filter(change -> change.x() == 2).findFirst().orElseThrow();
        assertNull(added.before());
        assertEquals("minecraft:glass", added.after());
        BlockSnapshotDiff.Change changed = result.changes().stream()
                .filter(change -> change.x() == 0).findFirst().orElseThrow();
        assertEquals("minecraft:stone", changed.before());
        assertEquals("minecraft:oak_planks", changed.after());
    }

    @Test
    void changesAreOrderedByYThenXThenZ() {
        Map<BlockSnapshotDiff.Pos, String> empty = snapshot();
        Map<BlockSnapshotDiff.Pos, String> after = snapshot(
                5, 1, 0, "a",
                1, 0, 9, "b",
                1, 0, 3, "c",
                2, 0, 3, "d");
        BlockSnapshotDiff.Result result = BlockSnapshotDiff.diff(empty, after);
        assertEquals(
                new BlockSnapshotDiff.Pos(1, 0, 3),
                new BlockSnapshotDiff.Pos(result.changes().get(0).x(), result.changes().get(0).y(), result.changes().get(0).z()));
        assertEquals(
                new BlockSnapshotDiff.Pos(1, 0, 9),
                new BlockSnapshotDiff.Pos(result.changes().get(1).x(), result.changes().get(1).y(), result.changes().get(1).z()));
        assertEquals(
                new BlockSnapshotDiff.Pos(2, 0, 3),
                new BlockSnapshotDiff.Pos(result.changes().get(2).x(), result.changes().get(2).y(), result.changes().get(2).z()));
        assertEquals(
                new BlockSnapshotDiff.Pos(5, 1, 0),
                new BlockSnapshotDiff.Pos(result.changes().get(3).x(), result.changes().get(3).y(), result.changes().get(3).z()));
    }

    @Test
    void truncationKeepsTheTrueChangeCount() {
        Map<BlockSnapshotDiff.Pos, String> before = new HashMap<>();
        Map<BlockSnapshotDiff.Pos, String> after = new HashMap<>();
        for (int i = 0; i < 300; i++) {
            after.put(new BlockSnapshotDiff.Pos(i, 0, 0), "minecraft:stone");
        }
        BlockSnapshotDiff.Result result = BlockSnapshotDiff.diff(before, after);
        assertEquals(300, result.changeCount());
        assertEquals(BlockSnapshotDiff.MAX_RETURNED_CHANGES, result.changes().size());
        assertTrue(result.truncated());
    }

    @Test
    void changeJsonCarriesBothStates() {
        BlockSnapshotDiff.Change change = new BlockSnapshotDiff.Change(
                1, 2, 3, "minecraft:dirt", "minecraft:oak_stairs[facing=north]");
        var json = change.toJson();
        assertEquals(1, json.get("x").getAsInt());
        assertEquals("minecraft:dirt", json.get("before").getAsString());
        assertEquals("minecraft:oak_stairs[facing=north]", json.get("after").getAsString());
    }
}
