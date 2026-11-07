package crkcel.mcpForMinecraft.client.jobs;

import com.google.gson.JsonArray;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.net.McpWebSocketServer;
import net.minecraft.core.BlockPos;

import java.util.List;
import java.util.Map;

/**
 * Protocol writer for job lifecycle events: serializes {@link JobExecutor}
 * listener callbacks into the JSON envelopes broadcast over the bridge, plus
 * the shared JSON field helpers used by the ingestion replies.
 */
public final class JobProtocol implements JobExecutor.Listener {
    private final McpWebSocketServer server;

    public JobProtocol(McpWebSocketServer server) {
        this.server = server;
    }

    @Override
    public void accepted(JobExecutor.JobAccepted accepted) {
        JsonObject json = new JsonObject();
        json.addProperty("type", "jobAccepted");
        json.addProperty("jobId", accepted.jobId());
        json.addProperty("strategy", accepted.strategy());
        json.addProperty("total", accepted.total());
        json.addProperty("dataTotal", accepted.dataTotal());
        json.addProperty("entityTotal", accepted.entityTotal());
        json.addProperty("undo", accepted.undo());
        addOrigin(json, accepted.origin());
        addBounds(json, accepted.bounds());
        addWarnings(json, accepted.warnings());
        if (accepted.safety() != null) {
            json.add("safety", accepted.safety().toJson());
        }
        server.broadcast(json);
    }

    @Override
    public void progress(String jobId, int done, int total) {
        JsonObject progress = new JsonObject();
        progress.addProperty("type", "progress");
        progress.addProperty("jobId", jobId);
        progress.addProperty("done", done);
        progress.addProperty("total", total);
        server.broadcast(progress);
    }

    @Override
    public void completed(JobExecutor.JobOutcome outcome) {
        JsonObject done = new JsonObject();
        done.addProperty("type", "jobDone");
        done.addProperty("jobId", outcome.jobId());
        done.addProperty("strategy", outcome.strategy());
        done.addProperty("total", outcome.total());
        done.addProperty("placed", outcome.placed());
        done.addProperty("skipped", outcome.skipped());
        done.addProperty("dataApplied", outcome.dataApplied());
        done.addProperty("entitiesApplied", outcome.entitiesApplied());
        done.addProperty("millis", outcome.millis());
        if (outcome.note() != null) {
            done.addProperty("note", outcome.note());
        }
        addSkipStats(done, outcome.skipReasons(), outcome.skippedSamples(), outcome.unverified());
        addWarnings(done, outcome.warnings());
        done.addProperty("undoAvailable", outcome.undoAvailable());
        done.addProperty("undoDepth", outcome.undoDepth());
        addUndoBounds(done, outcome.undoBbox());
        addOrigin(done, outcome.origin());
        addBounds(done, outcome.bounds());
        done.addProperty("paused", outcome.paused());
        done.addProperty("pausedDuringJob", outcome.pausedDuringJob());
        done.addProperty("windowActive", outcome.windowActive());
        done.addProperty("serverPaused", outcome.serverPaused());
        done.addProperty("pauseSuppressed", outcome.pauseSuppressed());
        done.addProperty("viewMayBeStale", outcome.viewMayBeStale());
        server.broadcast(done);
    }

    @Override
    public void failed(JobExecutor.JobFailure failure) {
        JsonObject error = new JsonObject();
        error.addProperty("type", "jobError");
        error.addProperty("jobId", failure.jobId());
        error.addProperty("message", failure.message());
        error.addProperty("code", failure.code());
        if (failure.requestId() != null) {
            error.addProperty("requestId", failure.requestId());
        }
        addOrigin(error, failure.origin());
        addBounds(error, failure.bounds());
        error.addProperty("placed", failure.placed());
        error.addProperty("skipped", failure.skipped());
        error.addProperty("dataApplied", failure.dataApplied());
        error.addProperty("entitiesApplied", failure.entitiesApplied());
        addSkipStats(error, failure.skipReasons(), failure.skippedSamples(), failure.unverified());
        addWarnings(error, failure.warnings());
        error.addProperty("undoAvailable", failure.undoAvailable());
        error.addProperty("undoDepth", failure.undoDepth());
        server.broadcast(error);
    }

    @Override
    public void undoCompleted(JobExecutor.UndoOutcome outcome) {
        JsonObject done = new JsonObject();
        done.addProperty("type", "undoDone");
        if (outcome.undoneJobId() != null) {
            done.addProperty("jobId", outcome.undoneJobId());
        }
        if (outcome.requestId() != null) {
            done.addProperty("requestId", outcome.requestId());
        }
        done.addProperty("restored", outcome.restored());
        done.addProperty("skipped", outcome.skipped());
        done.addProperty("dataApplied", outcome.dataApplied());
        done.addProperty("entitiesApplied", outcome.entitiesApplied());
        if (outcome.note() != null) {
            done.addProperty("note", outcome.note());
        }
        addSkipStats(done, outcome.skipReasons(), outcome.skippedSamples(), outcome.unverified());
        addBounds(done, outcome.bbox());
        done.addProperty("undoDepth", outcome.undoDepth());
        addUndoBounds(done, outcome.undoBbox());
        done.addProperty("partial", outcome.partial());
        done.addProperty("popped", outcome.popped());
        done.addProperty("paused", outcome.paused());
        done.addProperty("windowActive", outcome.windowActive());
        done.addProperty("serverPaused", outcome.serverPaused());
        done.addProperty("pauseSuppressed", outcome.pauseSuppressed());
        server.broadcast(done);
    }

    public static void addOrigin(JsonObject target, BlockPos origin) {
        if (origin == null) {
            target.add("origin", JsonNull.INSTANCE);
            return;
        }
        JsonArray array = new JsonArray();
        array.add(origin.getX());
        array.add(origin.getY());
        array.add(origin.getZ());
        target.add("origin", array);
    }

    public static void addBounds(JsonObject target, JobBounds bounds) {
        if (bounds == null) {
            target.add("bbox", JsonNull.INSTANCE);
        } else {
            target.add("bbox", bounds.toJson());
        }
    }

    public static void addUndoBounds(JsonObject target, JobBounds bounds) {
        if (bounds == null) {
            target.add("undoBbox", JsonNull.INSTANCE);
        } else {
            target.add("undoBbox", bounds.toJson());
        }
    }

    public static void addWarnings(JsonObject target, List<String> warnings) {
        JsonArray array = new JsonArray();
        if (warnings != null) {
            warnings.forEach(array::add);
        }
        target.add("warnings", array);
    }

    public static void addSkipStats(
            JsonObject target,
            Map<String, Integer> reasons,
            List<SkipSample> samples,
            int unverified) {
        JsonObject reasonObject = new JsonObject();
        if (reasons != null) {
            reasons.entrySet().stream()
                    .sorted(Map.Entry.comparingByKey())
                    .forEach(entry -> reasonObject.addProperty(entry.getKey(), entry.getValue()));
        }
        target.add("skipReasons", reasonObject);
        JsonArray sampleArray = new JsonArray();
        if (samples != null) {
            samples.forEach(sample -> sampleArray.add(sample.toJson()));
        }
        target.add("skippedSamples", sampleArray);
        target.addProperty("unverified", unverified);
    }
}
