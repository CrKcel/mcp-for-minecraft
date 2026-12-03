package crkcel.mcpForMinecraft.client.events;

import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class ProximityTrackerTest {
    private static ProximityTracker.Candidate candidate(String uuid, double distance) {
        return new ProximityTracker.Candidate(uuid, distance);
    }

    @Test
    void newEntityAnnouncesOnce() {
        ProximityTracker tracker = new ProximityTracker();
        assertEquals(List.of("a"), tracker.update(List.of(candidate("a", 3)), 10, 40, 32));
        // Still inside: stays silent.
        assertTrue(tracker.update(List.of(candidate("a", 2)), 15, 40, 32).isEmpty());
    }

    @Test
    void leavingAndReenteringRespectsCooldown() {
        ProximityTracker tracker = new ProximityTracker();
        tracker.update(List.of(candidate("a", 3)), 10, 40, 32);
        tracker.update(List.of(), 20, 40, 32);
        // Re-enters too soon: suppressed.
        assertTrue(tracker.update(List.of(candidate("a", 3)), 30, 40, 32).isEmpty());
        // Leaves again, then re-enters after the cooldown.
        tracker.update(List.of(), 60, 40, 32);
        assertEquals(List.of("a"), tracker.update(List.of(candidate("a", 3)), 90, 40, 32));
    }

    @Test
    void snapshotMarksEntitiesAsAnnounced() {
        ProximityTracker tracker = new ProximityTracker();
        tracker.markSnapshot(List.of("a", "b"), 5);
        assertTrue(tracker.update(List.of(candidate("a", 1), candidate("b", 2)), 10, 40, 32).isEmpty());
    }

    @Test
    void worldResetForgetsCooldowns() {
        ProximityTracker tracker = new ProximityTracker();
        tracker.update(List.of(candidate("a", 3)), 10, 40, 32);
        tracker.reset();
        assertEquals(List.of("a"), tracker.update(List.of(candidate("a", 3)), 12, 40, 32));
    }

    @Test
    void budgetDefersCandidatesToLaterRounds() {
        ProximityTracker tracker = new ProximityTracker();
        List<ProximityTracker.Candidate> four = List.of(
                candidate("a", 8), candidate("b", 1), candidate("c", 4), candidate("d", 2));
        List<String> first = tracker.update(four, 10, 40, 2);
        assertEquals(List.of("b", "d"), first);
        List<String> second = tracker.update(four, 11, 40, 2);
        assertEquals(List.of("c", "a"), second);
        assertTrue(tracker.update(four, 12, 40, 2).isEmpty());
    }

    @Test
    void departedEntitiesAreForgottenAsInside() {
        ProximityTracker tracker = new ProximityTracker();
        tracker.update(List.of(candidate("a", 3)), 10, 40, 32);
        tracker.update(List.of(), 20, 40, 32);
        // Re-entry with zero cooldown announces immediately.
        assertEquals(List.of("a"), tracker.update(List.of(candidate("a", 3)), 21, 0, 32));
    }
}
