package crkcel.mcpForMinecraft.client.events;

import com.google.gson.JsonArray;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/**
 * Pure block-snapshot differ for watched regions: compares two snapshots keyed
 * by position, reports every changed block in stable y → x → z order and caps
 * the returned sample while keeping the true change count. No Minecraft types.
 */
public final class BlockSnapshotDiff {
    public static final int MAX_RETURNED_CHANGES = 256;

    public record Pos(int x, int y, int z) implements Comparable<Pos> {
        @Override
        public int compareTo(Pos other) {
            int byY = Integer.compare(y, other.y);
            if (byY != 0) {
                return byY;
            }
            int byX = Integer.compare(x, other.x);
            if (byX != 0) {
                return byX;
            }
            return Integer.compare(z, other.z);
        }
    }

    public record Change(int x, int y, int z, String before, String after) {
        public JsonObject toJson() {
            JsonObject json = new JsonObject();
            json.addProperty("x", x);
            json.addProperty("y", y);
            json.addProperty("z", z);
            if (before == null) {
                json.add("before", JsonNull.INSTANCE);
            } else {
                json.addProperty("before", before);
            }
            if (after == null) {
                json.add("after", JsonNull.INSTANCE);
            } else {
                json.addProperty("after", after);
            }
            return json;
        }
    }

    public record Result(int changeCount, List<Change> changes, boolean truncated) {
        public static final Result EMPTY = new Result(0, List.of(), false);
    }

    private BlockSnapshotDiff() {
    }

    /** Diffs two snapshots (position → serialized block state); unchanged entries are skipped. */
    public static Result diff(Map<Pos, String> before, Map<Pos, String> after) {
        Set<Pos> keys = new HashSet<>(before.keySet());
        keys.addAll(after.keySet());
        List<Change> changes = new ArrayList<>();
        for (Pos pos : keys) {
            String previous = before.get(pos);
            String current = after.get(pos);
            if (!Objects.equals(previous, current)) {
                changes.add(new Change(pos.x(), pos.y(), pos.z(), previous, current));
            }
        }
        if (changes.isEmpty()) {
            return Result.EMPTY;
        }
        changes.sort(Comparator.comparingInt(Change::y)
                .thenComparingInt(Change::x)
                .thenComparingInt(Change::z));
        int changeCount = changes.size();
        if (changeCount > MAX_RETURNED_CHANGES) {
            return new Result(changeCount, List.copyOf(changes.subList(0, MAX_RETURNED_CHANGES)), true);
        }
        return new Result(changeCount, List.copyOf(changes), false);
    }

    public static JsonArray changesJson(List<Change> changes) {
        JsonArray array = new JsonArray();
        for (Change change : changes) {
            array.add(change.toJson());
        }
        return array;
    }
}
