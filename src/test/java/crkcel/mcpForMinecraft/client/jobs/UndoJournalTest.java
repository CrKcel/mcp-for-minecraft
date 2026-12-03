package crkcel.mcpForMinecraft.client.jobs;

import net.minecraft.core.BlockPos;
import net.minecraft.nbt.CompoundTag;
import org.junit.jupiter.api.Test;

import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class UndoJournalTest {
    @Test
    void duplicateBlockRecordsAreIgnored() {
        UndoJournal journal = new UndoJournal();
        BlockPos pos = new BlockPos(1, 2, 3);
        journal.record(pos, null);
        journal.record(pos, null);
        assertEquals(1, journal.size());
        assertFalse(journal.isTruncated());
    }

    @Test
    void recordedPositionsAreImmutableCopies() {
        UndoJournal journal = new UndoJournal();
        BlockPos.MutableBlockPos mutable = new BlockPos.MutableBlockPos();
        mutable.set(1, 2, 3);
        journal.record(mutable, null);
        mutable.set(9, 9, 9);

        BlockPos recorded = journal.entries().get(0).pos();
        assertEquals(new BlockPos(1, 2, 3), recorded);
        assertNotEquals(mutable, recorded);
    }

    @Test
    void blockEntitySnapshotsCopyTheirNbt() {
        UndoJournal journal = new UndoJournal();
        CompoundTag tag = new CompoundTag();
        tag.putInt("count", 1);
        BlockPos pos = new BlockPos(4, 5, 6);

        journal.recordBe(pos, tag);
        journal.recordBe(pos, tag);
        tag.putInt("count", 2);

        assertEquals(1, journal.beEntries().size());
        assertEquals(1, journal.beEntries().get(0).nbt().getIntOr("count", 0));
    }

    @Test
    void entityUuidsSkipNulls() {
        UndoJournal journal = new UndoJournal();
        UUID uuid = UUID.randomUUID();
        journal.recordEntity(null);
        journal.recordEntity(uuid);
        assertEquals(1, journal.entityUuids().size());
        assertEquals(uuid, journal.entityUuids().get(0));
    }

    @Test
    void isEmptyTracksAllThreeChannels() {
        UndoJournal journal = new UndoJournal();
        assertTrue(journal.isEmpty());
        journal.recordEntity(UUID.randomUUID());
        assertFalse(journal.isEmpty());
    }

    @Test
    void accessorsReturnDefensiveCopies() {
        UndoJournal journal = new UndoJournal();
        journal.record(new BlockPos(0, 0, 0), null);
        var entries = journal.entries();
        assertThrows(UnsupportedOperationException.class,
                () -> entries.add(new UndoJournal.Entry(new BlockPos(1, 1, 1), null)));
    }
}
