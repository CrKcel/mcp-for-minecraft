package crkcel.mcpForMinecraft.client.events;

import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Pure proximity state machine over UUIDs: an entity announces itself once when
 * it enters the radius, stays silent while inside, and must leave plus cool
 * down before it can announce again. A per-round budget defers extra candidates
 * to later rounds instead of dropping them. No Minecraft types.
 */
public final class ProximityTracker {
    public record Candidate(String uuid, double distance) {
    }

    private static final class State {
        boolean inside;
        long lastEventTick = -1;
    }

    private final Map<String, State> states = new HashMap<>();

    public void reset() {
        states.clear();
    }

    /**
     * Returns the UUIDs that just entered (nearest first, at most
     * {@code maxPerRound}). Candidates deferred by the budget are retried on
     * later rounds.
     */
    public List<String> update(List<Candidate> inRange, long tick, long cooldownTicks, int maxPerRound) {
        Set<String> current = new HashSet<>(inRange.size());
        for (Candidate candidate : inRange) {
            current.add(candidate.uuid());
        }
        for (Map.Entry<String, State> entry : states.entrySet()) {
            if (!current.contains(entry.getKey())) {
                entry.getValue().inside = false;
            }
        }
        List<Candidate> sorted = new ArrayList<>(inRange);
        sorted.sort(Comparator.comparingDouble(Candidate::distance));
        List<String> announced = new ArrayList<>();
        for (Candidate candidate : sorted) {
            State state = states.computeIfAbsent(candidate.uuid(), key -> new State());
            boolean newlyInside = !state.inside;
            state.inside = true;
            if (!newlyInside) {
                continue;
            }
            boolean cooledDown = state.lastEventTick < 0 || tick - state.lastEventTick >= cooldownTicks;
            if (!cooledDown) {
                continue;
            }
            if (announced.size() >= maxPerRound) {
                state.inside = false;
                continue;
            }
            state.lastEventTick = tick;
            announced.add(candidate.uuid());
        }
        return announced;
    }

    /** Marks the given UUIDs as already-inside so a snapshot does not re-announce them. */
    public void markSnapshot(Collection<String> uuids, long tick) {
        for (String uuid : uuids) {
            State state = states.computeIfAbsent(uuid, key -> new State());
            state.inside = true;
            state.lastEventTick = tick;
        }
    }
}
