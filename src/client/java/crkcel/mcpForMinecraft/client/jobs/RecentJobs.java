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

        /** Builder for the 23-field entry; the shared tail (client pause state) is filled by JobExecutor. */
        public static Builder builder() {
            return new Builder();
        }

        public static final class Builder {
            private String jobId;
            private String kind = "build";
            private String dimension = "unknown";
            private String strategy;
            private BlockPos origin;
            private JobBounds bounds;
            private int total;
            private int placed;
            private int skipped;
            private Map<String, Integer> skipReasons = Map.of();
            private List<SkipSample> skippedSamples = List.of();
            private int unverified;
            private long millis;
            private String note = "";
            private String status = "completed";
            private boolean undoable;
            private int undoDepth;
            private long createdAt;
            private boolean paused;
            private boolean pausedDuringJob;
            private boolean windowActive;
            private boolean serverPaused;
            private boolean pauseSuppressed;
            private List<String> warnings = List.of();

            public Builder jobId(String value) { this.jobId = value; return this; }
            public Builder kind(String value) { this.kind = value; return this; }
            public Builder dimension(String value) { this.dimension = value; return this; }
            public Builder strategy(String value) { this.strategy = value; return this; }
            public Builder origin(BlockPos value) { this.origin = value; return this; }
            public Builder bounds(JobBounds value) { this.bounds = value; return this; }
            public Builder total(int value) { this.total = value; return this; }
            public Builder placed(int value) { this.placed = value; return this; }
            public Builder skipped(int value) { this.skipped = value; return this; }
            public Builder skipReasons(Map<String, Integer> value) { this.skipReasons = value; return this; }
            public Builder skippedSamples(List<SkipSample> value) { this.skippedSamples = value; return this; }
            public Builder unverified(int value) { this.unverified = value; return this; }
            public Builder millis(long value) { this.millis = value; return this; }
            public Builder note(String value) { this.note = value; return this; }
            public Builder status(String value) { this.status = value; return this; }
            public Builder undoable(boolean value) { this.undoable = value; return this; }
            public Builder undoDepth(int value) { this.undoDepth = value; return this; }
            public Builder createdAt(long value) { this.createdAt = value; return this; }
            public Builder paused(boolean value) { this.paused = value; return this; }
            public Builder pausedDuringJob(boolean value) { this.pausedDuringJob = value; return this; }
            public Builder windowActive(boolean value) { this.windowActive = value; return this; }
            public Builder serverPaused(boolean value) { this.serverPaused = value; return this; }
            public Builder pauseSuppressed(boolean value) { this.pauseSuppressed = value; return this; }
            public Builder warnings(List<String> value) { this.warnings = value; return this; }

            public Entry build() {
                return new Entry(jobId, kind, dimension, strategy, origin, bounds, total, placed, skipped,
                        skipReasons, skippedSamples, unverified, millis, note, status, undoable, undoDepth,
                        createdAt, paused, pausedDuringJob, windowActive, serverPaused, pauseSuppressed, warnings);
            }
        }
    }

    public void add(Entry entry) {
        entries.addLast(entry);
        while (entries.size() > MAX_ENTRIES) {
            entries.removeFirst();
        }
    }

    public List<Entry> recent(int limit) {
        int capped = Math.clamp(limit, 1, MAX_ENTRIES);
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
