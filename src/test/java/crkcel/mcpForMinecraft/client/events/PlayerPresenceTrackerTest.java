package crkcel.mcpForMinecraft.client.events;

import org.junit.jupiter.api.Test;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class PlayerPresenceTrackerTest {
    private static Map<String, String> online(String... uuidNamePairs) {
        Map<String, String> map = new LinkedHashMap<>();
        for (int i = 0; i < uuidNamePairs.length; i += 2) {
            map.put(uuidNamePairs[i], uuidNamePairs[i + 1]);
        }
        return map;
    }

    @Test
    void firstSampleIsSilentBaseline() {
        PlayerPresenceTracker tracker = new PlayerPresenceTracker();
        assertTrue(tracker.update(online("u1", "Alice", "u2", "Bob")).isEmpty());
    }

    @Test
    void newUuidProducesJoin() {
        PlayerPresenceTracker tracker = new PlayerPresenceTracker();
        tracker.update(online("u1", "Alice"));
        List<PlayerPresenceTracker.Event> events = tracker.update(online("u1", "Alice", "u2", "Bob"));
        assertEquals(1, events.size());
        assertEquals(new PlayerPresenceTracker.Event("join", "Bob", "u2"), events.getFirst());
    }

    @Test
    void vanishedUuidProducesLeaveWithLastName() {
        PlayerPresenceTracker tracker = new PlayerPresenceTracker();
        tracker.update(online("u1", "Alice", "u2", "Bob"));
        List<PlayerPresenceTracker.Event> events = tracker.update(online("u1", "Alice"));
        assertEquals(1, events.size());
        assertEquals(new PlayerPresenceTracker.Event("leave", "Bob", "u2"), events.getFirst());
    }

    @Test
    void renameDoesNotProduceEvents() {
        PlayerPresenceTracker tracker = new PlayerPresenceTracker();
        tracker.update(online("u1", "Alice"));
        assertTrue(tracker.update(online("u1", "Alice2")).isEmpty());
        // The renamed entry leaves with its updated name.
        List<PlayerPresenceTracker.Event> events = tracker.update(online());
        assertEquals(new PlayerPresenceTracker.Event("leave", "Alice2", "u1"), events.getFirst());
    }

    @Test
    void resetRebuildsBaselineWithoutFakeEvents() {
        PlayerPresenceTracker tracker = new PlayerPresenceTracker();
        tracker.update(online("u1", "Alice"));
        tracker.reset();
        assertTrue(tracker.update(online("u1", "Alice", "u2", "Bob")).isEmpty());
    }
}
