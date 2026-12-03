package crkcel.mcpForMinecraft.client.jobs;

import net.minecraft.core.BlockPos;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotSame;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class UndoRecordTest {
    @Test
    void copiesMutableCollections() {
        List<UndoJournal.Entry> entries = new ArrayList<>();
        entries.add(new UndoJournal.Entry(new BlockPos(0, 0, 0), null));

        UndoRecord record = new UndoRecord("job-1", "minecraft:overworld", null,
                entries, null, null, 0, 0, false, false, false, 0L);

        entries.add(new UndoJournal.Entry(new BlockPos(1, 1, 1), null));
        assertEquals(1, record.entries().size());
        assertNotSame(entries, record.entries());
    }

    @Test
    void nullOptionalCollectionsBecomeEmpty() {
        UndoRecord record = new UndoRecord("job-1", "minecraft:overworld", null,
                List.of(), null, null, 0, 0, false, false, false, 0L);
        assertTrue(record.beEntries().isEmpty());
        assertTrue(record.entityUuids().isEmpty());
    }

    @Test
    void entityUuidsAreDefensivelyCopied() {
        List<UUID> uuids = new ArrayList<>();
        uuids.add(UUID.randomUUID());
        UndoRecord record = new UndoRecord("job-1", "minecraft:overworld", null,
                List.of(), List.of(), uuids, 0, 0, false, false, false, 0L);
        uuids.clear();
        assertEquals(1, record.entityUuids().size());
    }

    @Test
    void entriesAreImmutable() {
        UndoRecord record = new UndoRecord("job-1", "minecraft:overworld", null,
                List.of(new UndoJournal.Entry(new BlockPos(0, 0, 0), null)),
                List.of(), List.of(), 0, 0, false, false, false, 0L);
        assertThrows(UnsupportedOperationException.class,
                () -> record.entries().add(new UndoJournal.Entry(new BlockPos(1, 1, 1), null)));
    }
}
