package crkcel.mcpForMinecraft.client.events;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Pure diff of the online-player list: new UUIDs produce joins, vanished UUIDs
 * produce leaves (with the last known name), and renames only refresh the name.
 * The first sample after a reset is a silent baseline. No Minecraft types.
 */
public final class PlayerPresenceTracker {
    public record Event(String kind, String name, String uuid) {
    }

    /** uuid -> last known name; null means no baseline yet. */
    private Map<String, String> known;

    public void reset() {
        known = null;
    }

    public List<Event> update(Map<String, String> online) {
        Map<String, String> last = known;
        known = new LinkedHashMap<>(online);
        if (last == null) {
            return List.of();
        }
        List<Event> events = new ArrayList<>();
        for (Map.Entry<String, String> entry : online.entrySet()) {
            if (!last.containsKey(entry.getKey())) {
                events.add(new Event("join", entry.getValue(), entry.getKey()));
            }
        }
        for (Map.Entry<String, String> entry : last.entrySet()) {
            if (!online.containsKey(entry.getKey())) {
                events.add(new Event("leave", entry.getValue(), entry.getKey()));
            }
        }
        return events;
    }
}
