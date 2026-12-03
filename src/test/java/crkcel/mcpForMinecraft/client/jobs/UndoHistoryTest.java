package crkcel.mcpForMinecraft.client.jobs;

import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertTrue;

class UndoHistoryTest {
    private static UndoRecord record(String jobId) {
        return new UndoRecord(jobId, "minecraft:overworld", null,
                List.of(), List.of(), List.of(), 0, 0, false, false, false, 0L);
    }

    @Test
    void pushPeekAndDepth() {
        UndoHistory history = new UndoHistory();
        assertTrue(history.isEmpty());
        assertNull(history.peek());

        UndoRecord first = record("job-1");
        history.push(first);
        assertEquals(1, history.depth());
        assertSame(first, history.peek());
        assertFalse(history.isEmpty());
    }

    @Test
    void trimsToMaxDepthFromTheOldestSide() {
        UndoHistory history = new UndoHistory();
        for (int i = 0; i < UndoHistory.MAX_DEPTH + 1; i++) {
            history.push(record("job-" + i));
        }
        assertEquals(UndoHistory.MAX_DEPTH, history.depth());
        assertEquals("job-" + UndoHistory.MAX_DEPTH, history.peek().jobId());
    }

    @Test
    void removeIdentityRemovesOnlyThatRecord() {
        UndoHistory history = new UndoHistory();
        UndoRecord oldest = record("job-1");
        UndoRecord middle = record("job-2");
        UndoRecord newest = record("job-3");
        history.push(oldest);
        history.push(middle);
        history.push(newest);

        assertTrue(history.removeIdentity(middle));
        assertEquals(2, history.depth());
        assertSame(newest, history.peek());

        assertFalse(history.removeIdentity(record("job-1")), "a different instance with the same id is not identity-removed");
        assertFalse(history.removeIdentity(null));
    }

    @Test
    void clearResetsTheStack() {
        UndoHistory history = new UndoHistory();
        history.push(record("job-1"));
        history.clear();
        assertEquals(0, history.depth());
        assertTrue(history.isEmpty());
    }
}
