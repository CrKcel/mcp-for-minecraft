package crkcel.mcpForMinecraft.client.jobs;

import crkcel.mcpForMinecraft.client.jobs.placement.PlacementStrategy;
import crkcel.mcpForMinecraft.client.jobs.placement.StrategyDetector;
import crkcel.mcpForMinecraft.client.util.GamePauseGuard;
import net.minecraft.client.Minecraft;
import net.minecraft.core.BlockPos;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.Iterator;
import java.util.List;
import java.util.Map;

/** Drives one build job at a time from the client tick loop. */
public final class JobExecutor {
    public record JobAccepted(
            String jobId, String strategy, int total, boolean undo,
            BlockPos origin, JobBounds bounds, JobSafety safety, List<String> warnings) {
    }

    public record JobOutcome(
            String jobId, String strategy, int total, int placed, int skipped, long millis, String note,
            BlockPos origin, JobBounds bounds,
            Map<String, Integer> skipReasons, List<SkipSample> skippedSamples, int unverified,
            List<String> warnings,
            boolean undoAvailable, int undoDepth, JobBounds undoBbox,
            boolean paused, boolean pausedDuringJob, boolean windowActive, boolean serverPaused,
            boolean pauseSuppressed, boolean viewMayBeStale) {
    }

    public record JobFailure(
            String jobId, String message, String code, String requestId,
            BlockPos origin, JobBounds bounds, int placed, int skipped,
            Map<String, Integer> skipReasons, List<SkipSample> skippedSamples, int unverified,
            boolean undoAvailable, int undoDepth, List<String> warnings) {
    }

    public record UndoOutcome(
            String undoneJobId, int restored, int skipped, String note, String requestId,
            JobBounds bbox, int undoDepth, JobBounds undoBbox, boolean partial, boolean popped,
            Map<String, Integer> skipReasons, List<SkipSample> skippedSamples, int unverified,
            boolean paused, boolean windowActive, boolean serverPaused, boolean pauseSuppressed) {
    }

    public record UndoStart(boolean ok, String reason, String undoneJobId) {
    }

    public interface Listener {
        void accepted(JobAccepted accepted);

        void progress(String jobId, int done, int total);

        void completed(JobOutcome outcome);

        void failed(JobFailure failure);

        void undoCompleted(UndoOutcome outcome);
    }

    private static final int MAX_RUNTIME_WARNINGS = 10;

    private final Minecraft mc;
    private final GamePauseGuard pauseGuard;
    private final Listener listener;
    private final UndoHistory history = new UndoHistory();
    private final RecentJobs recentJobs = new RecentJobs();
    private final Deque<BuildJob> queue = new ArrayDeque<>();
    private final SkipStats skipStats = new SkipStats();
    private final List<String> runtimeWarnings = new ArrayList<>();

    private BuildJob current;
    private PlacementStrategy strategy;
    private UndoJournal activeJournal;
    private UndoRecord undoTarget;
    private String activeUndoRequestId;
    private int index;
    private int skipped;
    private int unverified;
    private int paceCounter;
    private boolean inFlight;
    private boolean cancelled;
    private boolean pausedDuringJob;
    private long startedAt;
    private long lastProgressAt;

    public JobExecutor(Minecraft mc, GamePauseGuard pauseGuard, Listener listener) {
        this.mc = mc;
        this.pauseGuard = pauseGuard;
        this.listener = listener;
    }

    public boolean isBusy() {
        return current != null || !queue.isEmpty();
    }

    public void submit(BuildJob job) {
        queue.add(job);
    }

    public boolean cancel(String jobId) {
        boolean found = false;
        if (jobId == null) {
            for (BuildJob queued : queue) {
                recordCancelledBeforeStart(queued, "cancelled before start");
            }
            queue.clear();
            found = true;
        } else {
            Iterator<BuildJob> iterator = queue.iterator();
            while (iterator.hasNext()) {
                BuildJob queued = iterator.next();
                if (queued.id().equals(jobId)) {
                    iterator.remove();
                    recordCancelledBeforeStart(queued, "cancelled before start");
                    found = true;
                    break;
                }
            }
        }
        if (current != null && (jobId == null || current.id().equals(jobId))) {
            cancelled = true;
            found = true;
            if (!inFlight) {
                finish("cancelled");
            }
        }
        return found;
    }

    public UndoStart undo(String requestId) {
        if (isBusy()) {
            return new UndoStart(false, "a job is still running", null);
        }
        UndoRecord record = history.peek();
        if (record == null) {
            return new UndoStart(false, "nothing to undo", null);
        }
        if (mc.level == null) {
            return new UndoStart(false, "not in a world", record.jobId());
        }
        String dimension = dimension();
        if (!record.dimension().equals(dimension)) {
            return new UndoStart(false,
                    "the next undo belongs to " + record.dimension() + ", but the player is in " + dimension,
                    record.jobId());
        }
        List<ResolvedOp> ops = new ArrayList<>(record.entries().size());
        for (UndoJournal.Entry entry : record.entries()) {
            ops.add(new ResolvedOp(entry.pos(), entry.state()));
        }
        undoTarget = record;
        activeUndoRequestId = requestId;
        queue.add(new BuildJob(
                "undo-" + System.currentTimeMillis(),
                ops,
                true,
                null,
                record.bounds(),
                null,
                System.currentTimeMillis()));
        return new UndoStart(true, null, record.jobId());
    }

    public boolean hasUndo() {
        return !history.isEmpty();
    }

    public int undoDepth() {
        return history.depth();
    }

    public UndoRecord undoNext() {
        return history.peek();
    }

    public RecentJobs recentJobs() {
        return recentJobs;
    }

    public String currentJobId() {
        return current == null ? null : current.id();
    }

    public int currentDone() {
        return index;
    }

    public int currentTotal() {
        return current == null ? 0 : current.ops().size();
    }

    public int queued() {
        return queue.size();
    }

    /** Full reset: used when the game leaves the world or the client stops. */
    public void resetAll() {
        queue.clear();
        clearCurrent();
        undoTarget = null;
        activeUndoRequestId = null;
        history.clear();
        recentJobs.clear();
        pauseGuard.forceRelease();
    }

    /** Bridge disconnect: stop work but keep undo history and recent jobs. */
    public void abortForBridge() {
        for (BuildJob queued : queue) {
            recordCancelledBeforeStart(queued, "cancelled before start (bridge disconnected)");
        }
        queue.clear();
        if (current != null) {
            cancelled = true;
            if (!inFlight) {
                finish("cancelled");
            }
        }
    }

    public void tick() {
        if (mc.level == null || mc.player == null) {
            return;
        }
        if (current == null) {
            current = queue.poll();
            if (current == null) {
                return;
            }
            start();
            if (current == null) {
                return;
            }
        }
        if (inFlight) {
            return;
        }
        if (index >= current.ops().size()) {
            finish(cancelled ? "cancelled" : null);
            return;
        }
        if (++paceCounter < strategy.ticksPerOp()) {
            return;
        }
        paceCounter = 0;
        step();
    }

    private void start() {
        strategy = StrategyDetector.detect(mc);
        if (strategy == null) {
            BuildJob failedJob = current;
            current = null;
            String message = "no placement strategy available (requires singleplayer, op level 2, or creative mode)";
            recordNoStrategy(failedJob, message);
            listener.failed(new JobFailure(
                    failedJob.id(),
                    message,
                    "no_strategy",
                    null,
                    failedJob.origin(),
                    failedJob.bounds(),
                    0,
                    0,
                    Map.of(),
                    List.of(),
                    0,
                    hasUndo(),
                    undoDepth(),
                    warningsFor(failedJob)));
            return;
        }
        pauseGuard.acquire();
        pausedDuringJob = pausedOrUnfocused();
        activeJournal = current.undo() ? null : new UndoJournal();
        skipStats.clear();
        runtimeWarnings.clear();
        index = 0;
        skipped = 0;
        unverified = 0;
        cancelled = false;
        inFlight = false;
        paceCounter = 0;
        startedAt = System.currentTimeMillis();
        lastProgressAt = startedAt;
        listener.accepted(new JobAccepted(
                current.id(),
                strategy.id(),
                current.ops().size(),
                current.undo(),
                current.origin(),
                current.bounds(),
                current.safety(),
                warningsFor(current)));
        listener.progress(current.id(), 0, current.ops().size());
    }

    private void step() {
        int budget = Math.max(1, strategy.opsPerTick());
        int end = Math.min(index + budget, current.ops().size());
        List<ResolvedOp> batch = current.ops().subList(index, end);
        if (!current.undo() && activeJournal != null && mc.level != null) {
            for (ResolvedOp op : batch) {
                try {
                    activeJournal.record(op.pos(), mc.level.getBlockState(op.pos()));
                } catch (RuntimeException ignored) {
                    // unloaded client chunk: undo stays best-effort for this block
                }
            }
        }
        pausedDuringJob |= pausedOrUnfocused();
        index = end;
        inFlight = true;
        BuildJob job = current;
        try {
            strategy.execute(batch, result -> {
                if (current != job) {
                    return;
                }
                inFlight = false;
                if (result != null) {
                    skipped += Math.max(0, result.skipped());
                    unverified += Math.max(0, result.unverified());
                    skipStats.merge(result);
                    String note = result.note();
                    if (note != null && !note.isBlank()
                            && runtimeWarnings.size() < MAX_RUNTIME_WARNINGS
                            && !runtimeWarnings.contains(note)) {
                        runtimeWarnings.add(note);
                    }
                }
                if (cancelled) {
                    finish("cancelled");
                } else {
                    maybeProgress();
                }
            });
        } catch (RuntimeException e) {
            inFlight = false;
            if (current == job) {
                failCurrent(job, "placement error: " + e.getMessage());
            }
        }
    }

    private void maybeProgress() {
        long now = System.currentTimeMillis();
        if (now - lastProgressAt >= 250 || index >= current.ops().size()) {
            lastProgressAt = now;
            listener.progress(current.id(), index, current.ops().size());
        }
    }

    private void finish(String note) {
        BuildJob job = current;
        if (job == null) {
            return;
        }
        int total = job.ops().size();
        int placed = Math.max(0, index - skipped);
        long millis = System.currentTimeMillis() - startedAt;
        String strategyId = strategy == null ? null : strategy.id();
        List<String> warnings = warningsFor(job);
        Map<String, Integer> reasons = skipStats.counts();
        List<SkipSample> samples = skipStats.samples();
        int unverifiedCount = unverified;
        String dimension = dimension();

        if (job.undo()) {
            UndoRecord target = undoTarget;
            String requestId = activeUndoRequestId;
            undoTarget = null;
            activeUndoRequestId = null;
            boolean partial = "cancelled".equals(note) || (skipped > 0 && !"direct".equals(strategyId));
            boolean popped = !"cancelled".equals(note) && history.removeIdentity(target);
            JobBounds bbox = target == null ? job.bounds() : target.bounds();
            UndoRecord next = history.peek();
            boolean paused = mc.isPaused();
            boolean windowActive = mc.isWindowActive();
            boolean serverPaused = serverPaused();
            boolean pauseSuppressed = pauseGuard.isSuppressed();
            boolean pausedDuringJobValue = pausedDuringJob;
            int depth = history.depth();
            clearCurrent();
            pauseGuard.release();
            UndoOutcome outcome = new UndoOutcome(
                    target == null ? null : target.jobId(),
                    placed,
                    skipped,
                    note,
                    requestId,
                    bbox,
                    depth,
                    next == null ? null : next.bounds(),
                    partial,
                    popped,
                    reasons,
                    samples,
                    unverifiedCount,
                    paused,
                    windowActive,
                    serverPaused,
                    pauseSuppressed);
            recentJobs.add(new RecentJobs.Entry(
                    job.id(),
                    "undo",
                    dimension,
                    strategyId,
                    job.origin(),
                    bbox,
                    total,
                    placed,
                    skipped,
                    reasons,
                    samples,
                    unverifiedCount,
                    millis,
                    note,
                    "cancelled".equals(note) ? "undo_cancelled" : "undo_completed",
                    !history.isEmpty(),
                    depth,
                    job.createdAt(),
                    paused,
                    pausedDuringJobValue,
                    windowActive,
                    serverPaused,
                    pauseSuppressed,
                    warnings));
            listener.undoCompleted(outcome);
            return;
        }

        if (activeJournal != null && !activeJournal.isEmpty()) {
            List<UndoJournal.Entry> entries = activeJournal.entries();
            JobBounds bounds = JobBounds.ofEntries(entries);
            history.push(new UndoRecord(
                    job.id(),
                    dimension,
                    bounds,
                    entries,
                    placed,
                    skipped,
                    "cancelled".equals(note),
                    false,
                    System.currentTimeMillis()));
        }
        activeJournal = null;
        UndoRecord next = history.peek();
        boolean paused = mc.isPaused();
        boolean windowActive = mc.isWindowActive();
        boolean serverPaused = serverPaused();
        boolean pauseSuppressed = pauseGuard.isSuppressed();
        boolean viewMayBeStale = (paused || !windowActive || serverPaused) && !pauseSuppressed;
        boolean pausedDuringJobValue = pausedDuringJob;
        int depth = history.depth();
        clearCurrent();
        pauseGuard.release();
        JobOutcome outcome = new JobOutcome(
                job.id(),
                strategyId,
                total,
                placed,
                skipped,
                millis,
                note,
                job.origin(),
                job.bounds(),
                reasons,
                samples,
                unverifiedCount,
                warnings,
                !history.isEmpty(),
                depth,
                next == null ? null : next.bounds(),
                paused,
                pausedDuringJobValue,
                windowActive,
                serverPaused,
                pauseSuppressed,
                viewMayBeStale);
        recentJobs.add(new RecentJobs.Entry(
                job.id(),
                "build",
                dimension,
                strategyId,
                job.origin(),
                job.bounds(),
                total,
                placed,
                skipped,
                reasons,
                samples,
                unverifiedCount,
                millis,
                note,
                "cancelled".equals(note) ? "cancelled" : "completed",
                !history.isEmpty(),
                depth,
                job.createdAt(),
                paused,
                pausedDuringJobValue,
                windowActive,
                serverPaused,
                pauseSuppressed,
                warnings));
        listener.completed(outcome);
    }

    private void failCurrent(BuildJob job, String message) {
        if (job == null) {
            return;
        }
        int placed = Math.max(0, index - skipped);
        long millis = System.currentTimeMillis() - startedAt;
        String strategyId = strategy == null ? null : strategy.id();
        String dimension = dimension();
        List<String> warnings = warningsFor(job);
        Map<String, Integer> reasons = skipStats.counts();
        List<SkipSample> samples = skipStats.samples();
        int unverifiedCount = unverified;
        String requestId = job.undo() ? activeUndoRequestId : null;

        if (!job.undo() && activeJournal != null && !activeJournal.isEmpty()) {
            List<UndoJournal.Entry> entries = activeJournal.entries();
            JobBounds bounds = JobBounds.ofEntries(entries);
            history.push(new UndoRecord(
                    job.id(),
                    dimension,
                    bounds,
                    entries,
                    placed,
                    skipped,
                    cancelled,
                    true,
                    System.currentTimeMillis()));
        }
        activeJournal = null;
        undoTarget = null;
        activeUndoRequestId = null;
        boolean paused = mc.isPaused();
        boolean windowActive = mc.isWindowActive();
        boolean serverPaused = serverPaused();
        boolean pauseSuppressed = pauseGuard.isSuppressed();
        boolean pausedDuringJobValue = pausedDuringJob;
        int depth = history.depth();
        clearCurrent();
        pauseGuard.release();
        recentJobs.add(new RecentJobs.Entry(
                job.id(),
                job.undo() ? "undo" : "build",
                dimension,
                strategyId,
                job.origin(),
                job.bounds(),
                job.ops().size(),
                placed,
                skipped,
                reasons,
                samples,
                unverifiedCount,
                millis,
                message,
                job.undo() ? "undo_failed" : "failed",
                !history.isEmpty(),
                depth,
                job.createdAt(),
                paused,
                pausedDuringJobValue,
                windowActive,
                serverPaused,
                pauseSuppressed,
                warnings));
        listener.failed(new JobFailure(
                job.id(),
                message,
                "placement_error",
                requestId,
                job.origin(),
                job.bounds(),
                placed,
                skipped,
                reasons,
                samples,
                unverifiedCount,
                !history.isEmpty(),
                depth,
                warnings));
    }

    private void recordNoStrategy(BuildJob job, String message) {
        if (job == null) {
            return;
        }
        recentJobs.add(new RecentJobs.Entry(
                job.id(),
                "build",
                dimension(),
                null,
                job.origin(),
                job.bounds(),
                job.ops().size(),
                0,
                0,
                Map.of(),
                List.of(),
                0,
                0,
                message,
                "no_strategy",
                hasUndo(),
                undoDepth(),
                job.createdAt(),
                mc.isPaused(),
                false,
                mc.isWindowActive(),
                serverPaused(),
                pauseGuard.isSuppressed(),
                safetyWarnings(job)));
    }

    private void recordCancelledBeforeStart(BuildJob job, String note) {
        recentJobs.add(new RecentJobs.Entry(
                job.id(),
                job.undo() ? "undo" : "build",
                dimension(),
                null,
                job.origin(),
                job.bounds(),
                job.ops().size(),
                0,
                0,
                Map.of(),
                List.of(),
                0,
                0,
                note,
                "cancelled",
                hasUndo(),
                undoDepth(),
                job.createdAt(),
                mc.isPaused(),
                false,
                mc.isWindowActive(),
                serverPaused(),
                pauseGuard.isSuppressed(),
                safetyWarnings(job)));
    }

    private List<String> warningsFor(BuildJob job) {
        List<String> warnings = new ArrayList<>();
        if (job.safety() != null) {
            warnings.addAll(job.safety().warnings());
        }
        for (String warning : runtimeWarnings) {
            if (!warnings.contains(warning)) {
                warnings.add(warning);
            }
        }
        return List.copyOf(warnings);
    }

    private List<String> safetyWarnings(BuildJob job) {
        return job.safety() == null ? List.of() : job.safety().warnings();
    }

    private void clearCurrent() {
        current = null;
        strategy = null;
        activeJournal = null;
        inFlight = false;
        cancelled = false;
        index = 0;
        pausedDuringJob = false;
        skipStats.clear();
        runtimeWarnings.clear();
    }

    private String dimension() {
        return mc.level == null ? "unknown" : mc.level.dimension().identifier().toString();
    }

    private boolean pausedOrUnfocused() {
        return mc.isPaused() || !mc.isWindowActive() || serverPaused();
    }

    private boolean serverPaused() {
        return mc.getSingleplayerServer() != null && mc.getSingleplayerServer().isPaused();
    }
}
