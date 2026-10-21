package crkcel.mcpForMinecraft.client.jobs;

import com.google.gson.JsonArray;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import net.minecraft.core.BlockPos;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Map;

/** Bounded history of completed/failed/cancelled jobs (newest last). */
public final class RecentJobs {
    public static final int MAX_ENTRIES = 50;

    private final Deque<Entry> entries = new ArrayDeque<>();

    public record Entry(
            String jobId,
            String kind,
            String dimension,
            String strategy,
            BlockPos origin,
            JobBounds bounds,
            int total,
            int placed,
            int skipped,
            Map<String, Integer> skipReasons,
            List<SkipSample> skippedSamples,
            int unverified,
            long millis,
            String note,
            String status,
            boolean undoable,
            int undoDepth,
            long createdAt,
            boolean paused,
            boolean pausedDuringJob,
            boolean windowActive,
            boolean serverPaused,
            boolean pauseSuppressed,
            List<String> warnings) {

        public JsonObject toJson() {
            JsonObject json = new JsonObject();
            json.addProperty("jobId", jobId);
            json.addProperty("kind", kind);
            json.addProperty("dimension", dimension);
            if (strategy == null) {
                json.add("strategy", JsonNull.INSTANCE);
            } else {
                json.addProperty("strategy", strategy);
            }
            if (origin == null) {
                json.add("origin", JsonNull.INSTANCE);
            } else {
                JsonArray originArray = new JsonArray();
                originArray.add(origin.getX());
                originArray.add(origin.getY());
                originArray.add(origin.getZ());
                json.add("origin", originArray);
            }
            if (bounds == null) {
                json.add("bbox", JsonNull.INSTANCE);
            } else {
                json.add("bbox", bounds.toJson());
            }
            json.addProperty("total", total);
            json.addProperty("placed", placed);
            json.addProperty("skipped", skipped);
            JsonObject reasons = new JsonObject();
            if (skipReasons != null) {
                skipReasons.entrySet().stream()
                        .sorted(Map.Entry.comparingByKey())
                        .forEach(entry -> reasons.addProperty(entry.getKey(), entry.getValue()));
            }
            json.add("skipReasons", reasons);
            JsonArray samples = new JsonArray();
            if (skippedSamples != null) {
                skippedSamples.forEach(sample -> samples.add(sample.toJson()));
            }
            json.add("skippedSamples", samples);
            json.addProperty("unverified", unverified);
            json.addProperty("millis", millis);
            if (note == null) {
                json.add("note", JsonNull.INSTANCE);
            } else {
                json.addProperty("note", note);
            }
            json.addProperty("status", status);
            json.addProperty("undoable", undoable);
            json.addProperty("undoDepth", undoDepth);
            json.addProperty("createdAt", createdAt);
            json.addProperty("paused", paused);
            json.addProperty("pausedDuringJob", pausedDuringJob);
            json.addProperty("windowActive", windowActive);
            json.addProperty("serverPaused", serverPaused);
            json.addProperty("pauseSuppressed", pauseSuppressed);
            JsonArray warningArray = new JsonArray();
            if (warnings != null) {
                warnings.forEach(warningArray::add);
            }
            json.add("warnings", warningArray);
            return json;
        }
    }

    public void add(Entry entry) {
        entries.addLast(entry);
        while (entries.size() > MAX_ENTRIES) {
            entries.removeFirst();
        }
    }

    public List<Entry> recent(int limit) {
        int capped = Math.max(1, Math.min(MAX_ENTRIES, limit));
        List<Entry> result = new ArrayList<>(capped);
        var iterator = entries.descendingIterator();
        while (iterator.hasNext() && result.size() < capped) {
            result.add(iterator.next());
        }
        return result;
    }

    public int size() {
        return entries.size();
    }

    public void clear() {
        entries.clear();
    }
}
