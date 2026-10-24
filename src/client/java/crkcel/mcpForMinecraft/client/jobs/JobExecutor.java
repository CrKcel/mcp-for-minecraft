package crkcel.mcpForMinecraft.client.jobs;

import crkcel.mcpForMinecraft.client.jobs.placement.PlacementStrategy;
import crkcel.mcpForMinecraft.client.jobs.placement.StrategyDetector;
import crkcel.mcpForMinecraft.client.util.GamePauseGuard;
import net.minecraft.client.Minecraft;
import net.minecraft.core.BlockPos;
import net.minecraft.world.level.block.EntityBlock;
import net.minecraft.world.level.block.entity.BlockEntity;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/** Drives one build job at a time from the client tick loop. */
public final class JobExecutor {
    public record JobAccepted(
            String jobId, String strategy, int total, int dataTotal, int entityTotal, boolean undo,
            BlockPos origin, JobBounds bounds, JobSafety safety, List<String> warnings) {
    }

    public record JobOutcome(
            String jobId, String strategy, int total, int placed, int skipped, long millis, String note,
            BlockPos origin, JobBounds bounds,
            Map<String, Integer> skipReasons, List<SkipSample> skippedSamples, int unverified,
            int dataApplied, int entitiesApplied,
            List<String> warnings,
            boolean undoAvailable, int undoDepth, JobBounds undoBbox,
            boolean paused, boolean pausedDuringJob, boolean windowActive, boolean serverPaused,
            boolean pauseSuppressed, boolean viewMayBeStale) {
    }

    public record JobFailure(
            String jobId, String message, String code, String requestId,
            BlockPos origin, JobBounds bounds, int placed, int skipped,
            Map<String, Integer> skipReasons, List<SkipSample> skippedSamples, int unverified,
            int dataApplied, int entitiesApplied,
            boolean undoAvailable, int undoDepth, List<String> warnings) {
    }

    public record UndoOutcome(
            String undoneJobId, int restored, int skipped, int dataApplied, int entitiesApplied,
            String note, String requestId,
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
    private final Set<Long> jobBlockPositions = new HashSet<>();
    private UndoRecord undoTarget;
    private String activeUndoRequestId;
    private int index;
    private int dataIndex;
    private int entityIndex;
    private int removeIndex;
    private int beIndex;
    private int blockSkipped;
    private int dataApplied;
    private int entitiesApplied;
    private int settleTicks;
    private int skipped;
    private int unverified;
    private int paceCounter;
    private boolean inFlight;
    private boolean cancelled;
    private boolean pausedDuringJob;
    private boolean journalIncomplete;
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
        if ((current != null && current.id().equals(job.id())) || queue.stream().anyMatch(q -> q.id().equals(job.id()))) {
            throw new IllegalArgumentException("a job with id '" + job.id() + "' is already queued or running");
        }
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
        List<ResolvedOp> ops = resolveUndoOps(record);
        undoTarget = record;
        activeUndoRequestId = requestId;
        queue.add(new BuildJob(
                "undo-" + System.currentTimeMillis(),
                record.dimension(),
                ops,
                List.of(),
                List.of(),
                record.entityUuids(),
                record.beEntries(),
                true,
                null,
                record.bounds(),
                null,
                System.currentTimeMillis()));
        return new UndoStart(true, null, record.jobId());
    }

    private List<ResolvedOp> resolveUndoOps(UndoRecord record) {
        List<UndoJournal.Entry> ordered = new ArrayList<>(record.entries());
        ordered.sort((a, b) -> {
            boolean aRemove = a.state().isAir();
            boolean bRemove = b.state().isAir();
            // Remove newly placed blocks top-down (block entities first) so
            // signs/banners do not pop when their support disappears; restore
            // old blocks bottom-up.
            if (aRemove != bRemove) {
                return aRemove ? -1 : 1;
            }
            if (aRemove) {
                int byY = Integer.compare(b.pos().getY(), a.pos().getY());
                if (byY != 0) {
                    return byY;
                }
                boolean aEntityBlock = isEntityBlockNow(a.pos());
                boolean bEntityBlock = isEntityBlockNow(b.pos());
                if (aEntityBlock != bEntityBlock) {
                    return aEntityBlock ? -1 : 1;
                }
            } else {
                int byY = Integer.compare(a.pos().getY(), b.pos().getY());
                if (byY != 0) {
                    return byY;
                }
            }
            int byX = Integer.compare(a.pos().getX(), b.pos().getX());
            return byX != 0 ? byX : Integer.compare(a.pos().getZ(), b.pos().getZ());
        });
        List<ResolvedOp> ops = new ArrayList<>(ordered.size());
        for (UndoJournal.Entry entry : ordered) {
            ops.add(new ResolvedOp(entry.pos(), entry.state()));
        }
        return ops;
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
        return index + dataIndex + entityIndex + removeIndex + beIndex;
    }

    public int currentTotal() {
        return current == null ? 0 : current.totalUnits();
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
            // Watchdog: if a placement strategy never delivers its callback
            // (server shutting down mid-batch, unexpected exception outside the
            // try/finally), the job would hold isBusy() and the pause guard forever.
            if (System.currentTimeMillis() - lastProgressAt > 60_000L) {
                failCurrent(current,
                        "placement strategy did not respond within 60s; job aborted",
                        "strategy_timeout");
            }
            return;
        }
        if (isDone()) {
            finish(cancelled ? "cancelled" : null);
            return;
        }
        if (!current.dimension().equals(dimension())) {
            failCurrent(current,
                    "the player changed dimension from " + current.dimension() + " to " + dimension()
                            + "; job aborted",
                    "dimension_changed");
            return;
        }
        if (++paceCounter < strategy.ticksPerOp()) {
            return;
        }
        paceCounter = 0;
        step();
    }

    private boolean isDone() {
        BuildJob job = current;
        if (job == null) {
            return true;
        }
        if (job.undo()) {
            return removeIndex >= job.removeEntities().size()
                    && index >= job.ops().size()
                    && beIndex >= job.beRestores().size();
        }
        return index >= job.ops().size()
                && settleTicks <= 0
                && dataIndex >= job.dataOps().size()
                && entityIndex >= job.entityOps().size();
    }

    private void start() {
        if (!current.dimension().equals(dimension())) {
            BuildJob failedJob = current;
            current = null;
            failBeforeStart(failedJob,
                    "the job was queued for " + failedJob.dimension() + " but the player is now in " + dimension(),
                    "dimension_changed");
            return;
        }
        strategy = StrategyDetector.detect(mc);
        if (strategy == null) {
            BuildJob failedJob = current;
            current = null;
            failBeforeStart(failedJob,
                    "no placement strategy available (requires singleplayer or op level 2)",
                    "no_strategy");
            return;
        }
        pauseGuard.acquire();
        pausedDuringJob = pausedOrUnfocused();
        activeJournal = current.undo() ? null : new UndoJournal();
        jobBlockPositions.clear();
        if (!current.undo()) {
            for (ResolvedOp op : current.ops()) {
                jobBlockPositions.add(op.pos().asLong());
            }
        }
        skipStats.clear();
        runtimeWarnings.clear();
        journalIncomplete = false;
        index = 0;
        dataIndex = 0;
        entityIndex = 0;
        removeIndex = 0;
        beIndex = 0;
        blockSkipped = 0;
        dataApplied = 0;
        entitiesApplied = 0;
        skipped = 0;
        unverified = 0;
        cancelled = false;
        inFlight = false;
        paceCounter = 0;
        boolean hasDecor = !current.dataOps().isEmpty() || !current.entityOps().isEmpty();
        settleTicks = !current.undo() && hasDecor && !current.ops().isEmpty() ? 1 : 0;
        startedAt = System.currentTimeMillis();
        lastProgressAt = startedAt;
        listener.accepted(new JobAccepted(
                current.id(),
                strategy.id(),
                current.totalUnits(),
                current.dataOps().size(),
                current.entityOps().size(),
                current.undo(),
                current.origin(),
                current.bounds(),
                current.safety(),
                warningsFor(current)));
        listener.progress(current.id(), 0, current.totalUnits());
    }

    private void step() {
        BuildJob job = current;
        if (job == null) {
            return;
        }
        if (job.undo()) {
            if (removeIndex < job.removeEntities().size()) {
                stepRemoveEntities();
            } else if (index < job.ops().size()) {
                stepBlocks();
            } else if (beIndex < job.beRestores().size()) {
                stepRestoreData();
            }
            return;
        }
        if (index < job.ops().size()) {
            stepBlocks();
        } else if (settleTicks > 0) {
            settleTicks--;
        } else if (dataIndex < job.dataOps().size()) {
            stepData();
        } else if (entityIndex < job.entityOps().size()) {
            stepEntities();
        }
    }

    private void stepBlocks() {
        int budget = Math.max(1, strategy.opsPerTick());
        int end = Math.min(index + budget, current.ops().size());
        List<ResolvedOp> batch = current.ops().subList(index, end);
        boolean direct = strategy != null && "direct".equals(strategy.id());
        if (!current.undo() && activeJournal != null && mc.level != null && !direct) {
            for (ResolvedOp op : batch) {
                if (isChunkUnloaded(op.pos())) {
                    // The client sees void air in unloaded chunks; journaling that
                    // would turn a later undo into "restore air" and destroy the
                    // real blocks on a multiplayer server.
                    journalIncomplete = true;
                    continue;
                }
                try {
                    var previous = mc.level.getBlockState(op.pos());
                    activeJournal.record(op.pos(), previous);
                    if (previous.getBlock() instanceof EntityBlock) {
                        BlockEntity blockEntity = mc.level.getBlockEntity(op.pos());
                        if (blockEntity != null) {
                            activeJournal.recordBe(
                                    op.pos(),
                                    blockEntity.saveWithFullMetadata(mc.level.registryAccess()));
                        }
                    }
                } catch (RuntimeException ignored) {
                    // command mode has no server-side API; undo stays best-effort on the client
                }
            }
        }
        if (journalIncomplete) {
            addRuntimeNote("Some undo snapshots were skipped because chunks were not loaded on the client; "
                    + "this job's undo may be incomplete.");
        }
        pausedDuringJob |= pausedOrUnfocused();
        int batchStart = index;
        index = end;
        inFlight = true;
        BuildJob job = current;
        try {
            strategy.execute(batch, result -> {
                if (current != job) {
                    return;
                }
                inFlight = false;
                int skippedNow = result == null ? 0 : Math.max(0, result.skipped());
                skipped += skippedNow;
                blockSkipped += skippedNow;
                if (result != null) {
                    unverified += Math.max(0, result.unverified());
                    skipStats.merge(result);
                    addRuntimeNote(result.note());
                    if (!current.undo() && activeJournal != null) {
                        for (BlockSnapshot snapshot : result.previousBlocks()) {
                            activeJournal.record(snapshot.pos(), snapshot.state());
                        }
                        for (BeSnapshot snapshot : result.previousBlockEntities()) {
                            activeJournal.recordBe(snapshot.pos(), snapshot.nbt());
                        }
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
            // The batch did not complete: rewind so `placed` does not count ops
            // that were never applied.
            index = batchStart;
            if (current == job) {
                failCurrent(job, "placement error: " + e.getMessage());
            }
        }
    }

    private void stepData() {
        int budget = Math.max(1, strategy.decorPerTick());
        int end = Math.min(dataIndex + budget, current.dataOps().size());
        List<ResolvedDataOp> batch = current.dataOps().subList(dataIndex, end);
        int size = batch.size();
        if (!current.undo() && activeJournal != null && mc.level != null
                && (strategy == null || !"direct".equals(strategy.id()))) {
            for (ResolvedDataOp op : batch) {
                if (jobBlockPositions.contains(op.pos().asLong())) {
                    // The block itself is part of this job; its previous state is
                    // already journaled and undo will restore air/that state.
                    continue;
                }
                if (isChunkUnloaded(op.pos())) {
                    journalIncomplete = true;
                    continue;
                }
                try {
                    BlockEntity blockEntity = mc.level.getBlockEntity(op.pos());
                    if (blockEntity != null) {
                        activeJournal.recordBe(
                                op.pos(),
                                blockEntity.saveWithFullMetadata(mc.level.registryAccess()));
                    }
                } catch (RuntimeException ignored) {
                    // command mode has no server-side API; best-effort on the client
                }
            }
        }
        pausedDuringJob |= pausedOrUnfocused();
        int dataStart = dataIndex;
        dataIndex = end;
        inFlight = true;
        BuildJob job = current;
        try {
            strategy.applyData(batch, result -> {
                if (current != job) {
                    return;
                }
                inFlight = false;
                int skippedNow = result == null ? 0 : Math.max(0, result.skipped());
                skipped += skippedNow;
                dataApplied += Math.max(0, size - skippedNow);
                if (result != null) {
                    unverified += Math.max(0, result.unverified());
                    skipStats.merge(result);
                    addRuntimeNote(result.note());
                    if (!current.undo() && activeJournal != null) {
                        for (BeSnapshot snapshot : result.previousBlockEntities()) {
                            if (!jobBlockPositions.contains(snapshot.pos().asLong())) {
                                activeJournal.recordBe(snapshot.pos(), snapshot.nbt());
                            }
                        }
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
            dataIndex = dataStart;
            if (current == job) {
                failCurrent(job, "decoration data error: " + e.getMessage());
            }
        }
    }

    private void stepEntities() {
        int budget = Math.max(1, strategy.decorPerTick());
        int end = Math.min(entityIndex + budget, current.entityOps().size());
        List<ResolvedEntityOp> batch = current.entityOps().subList(entityIndex, end);
        int size = batch.size();
        pausedDuringJob |= pausedOrUnfocused();
        int entityStart = entityIndex;
        entityIndex = end;
        inFlight = true;
        BuildJob job = current;
        try {
            strategy.applyEntities(batch, result -> {
                if (current != job) {
                    return;
                }
                inFlight = false;
                int skippedNow = result == null ? 0 : Math.max(0, result.skipped());
                skipped += skippedNow;
                entitiesApplied += Math.max(0, size - skippedNow);
                if (result != null) {
                    unverified += Math.max(0, result.unverified());
                    skipStats.merge(result);
                    addRuntimeNote(result.note());
                    if (!current.undo() && activeJournal != null) {
                        for (UUID uuid : result.spawnedEntities()) {
                            activeJournal.recordEntity(uuid);
                        }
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
            entityIndex = entityStart;
            if (current == job) {
                failCurrent(job, "decoration entity error: " + e.getMessage());
            }
        }
    }

    private void stepRemoveEntities() {
        int budget = Math.max(1, strategy.decorPerTick());
        int end = Math.min(removeIndex + budget, current.removeEntities().size());
        List<UUID> batch = current.removeEntities().subList(removeIndex, end);
        int size = batch.size();
        int removeStart = removeIndex;
        removeIndex = end;
        inFlight = true;
        BuildJob job = current;
        try {
            strategy.removeEntities(batch, result -> {
                if (current != job) {
                    return;
                }
                inFlight = false;
                int skippedNow = result == null ? 0 : Math.max(0, result.skipped());
                skipped += skippedNow;
                entitiesApplied += Math.max(0, size - skippedNow);
                if (result != null) {
                    skipStats.merge(result);
                    addRuntimeNote(result.note());
                }
                if (cancelled) {
                    finish("cancelled");
                } else {
                    maybeProgress();
                }
            });
        } catch (RuntimeException e) {
            inFlight = false;
            removeIndex = removeStart;
            if (current == job) {
                failCurrent(job, "entity undo error: " + e.getMessage());
            }
        }
    }

    private void stepRestoreData() {
        int budget = Math.max(1, strategy.decorPerTick());
        int end = Math.min(beIndex + budget, current.beRestores().size());
        List<BeSnapshot> batch = current.beRestores().subList(beIndex, end);
        List<ResolvedDataOp> ops = batch.stream()
                .map(snapshot -> new ResolvedDataOp(snapshot.pos(), snapshot.nbt()))
                .toList();
        int size = ops.size();
        int beStart = beIndex;
        beIndex = end;
        inFlight = true;
        BuildJob job = current;
        try {
            strategy.applyData(ops, result -> {
                if (current != job) {
                    return;
                }
                inFlight = false;
                int skippedNow = result == null ? 0 : Math.max(0, result.skipped());
                skipped += skippedNow;
                dataApplied += Math.max(0, size - skippedNow);
                if (result != null) {
                    unverified += Math.max(0, result.unverified());
                    skipStats.merge(result);
                    addRuntimeNote(result.note());
                }
                if (cancelled) {
                    finish("cancelled");
                } else {
                    maybeProgress();
                }
            });
        } catch (RuntimeException e) {
            inFlight = false;
            beIndex = beStart;
            if (current == job) {
                failCurrent(job, "block entity undo error: " + e.getMessage());
            }
        }
    }

    private void addRuntimeNote(String note) {
        if (note != null && !note.isBlank()
                && runtimeWarnings.size() < MAX_RUNTIME_WARNINGS
                && !runtimeWarnings.contains(note)) {
            runtimeWarnings.add(note);
        }
    }

    private void maybeProgress() {
        long now = System.currentTimeMillis();
        if (now - lastProgressAt >= 250 || currentDone() >= currentTotal()) {
            lastProgressAt = now;
            listener.progress(current.id(), currentDone(), currentTotal());
        }
    }

    private void finish(String note) {
        BuildJob job = current;
        if (job == null) {
            return;
        }
        if (activeJournal != null && activeJournal.isTruncated()) {
            addRuntimeNote("The undo journal hit its size limit; this job's undo record is incomplete.");
        }
        int total = job.totalUnits();
        int placed = Math.max(0, index - blockSkipped);
        long millis = System.currentTimeMillis() - startedAt;
        String strategyId = strategy == null ? null : strategy.id();
        List<String> warnings = warningsFor(job);
        Map<String, Integer> reasons = skipStats.counts();
        List<SkipSample> samples = skipStats.samples();
        int unverifiedCount = unverified;
        int dataAppliedCount = dataApplied;
        int entitiesAppliedCount = entitiesApplied;
        String dimension = job.dimension();

        if (job.undo()) {
            UndoRecord target = undoTarget;
            String requestId = activeUndoRequestId;
            undoTarget = null;
            activeUndoRequestId = null;
            boolean decorUndoOnCommand = !"direct".equals(strategyId)
                    && (!job.removeEntities().isEmpty() || !job.beRestores().isEmpty());
            // Any skip means part of the restore did not apply; keep the record
            // (partial) regardless of strategy so the undo can be retried instead
            // of silently losing the skipped block entity/entity restores.
            boolean partial = "cancelled".equals(note)
                    || skipped > 0
                    || decorUndoOnCommand
                    || journalIncomplete;
            boolean popped = !"cancelled".equals(note) && !partial && history.removeIdentity(target);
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
                    dataAppliedCount,
                    entitiesAppliedCount,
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
            List<BeSnapshot> beEntries = activeJournal.beEntries();
            JobBounds bounds = JobBounds.ofEntries(entries, beEntries);
            boolean truncated = activeJournal.isTruncated() || journalIncomplete;
            history.push(new UndoRecord(
                    job.id(),
                    dimension,
                    bounds,
                    entries,
                    beEntries,
                    activeJournal.entityUuids(),
                    placed,
                    skipped,
                    "cancelled".equals(note),
                    false,
                    truncated,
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
                dataAppliedCount,
                entitiesAppliedCount,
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
        failCurrent(job, message, "placement_error");
    }

    private void failCurrent(BuildJob job, String message, String code) {
        if (job == null) {
            return;
        }
        if (activeJournal != null && activeJournal.isTruncated()) {
            addRuntimeNote("The undo journal hit its size limit; this job's undo record is incomplete.");
        }
        int placed = Math.max(0, index - blockSkipped);
        long millis = System.currentTimeMillis() - startedAt;
        String strategyId = strategy == null ? null : strategy.id();
        String dimension = job.dimension();
        List<String> warnings = warningsFor(job);
        Map<String, Integer> reasons = skipStats.counts();
        List<SkipSample> samples = skipStats.samples();
        int unverifiedCount = unverified;
        int dataAppliedCount = dataApplied;
        int entitiesAppliedCount = entitiesApplied;
        String requestId = job.undo() ? activeUndoRequestId : null;

        if (!job.undo() && activeJournal != null && !activeJournal.isEmpty()) {
            List<UndoJournal.Entry> entries = activeJournal.entries();
            List<BeSnapshot> beEntries = activeJournal.beEntries();
            JobBounds bounds = JobBounds.ofEntries(entries, beEntries);
            history.push(new UndoRecord(
                    job.id(),
                    dimension,
                    bounds,
                    entries,
                    beEntries,
                    activeJournal.entityUuids(),
                    placed,
                    skipped,
                    cancelled,
                    true,
                    activeJournal.isTruncated() || journalIncomplete,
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
                job.totalUnits(),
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
                code,
                requestId,
                job.origin(),
                job.bounds(),
                placed,
                skipped,
                reasons,
                samples,
                unverifiedCount,
                dataAppliedCount,
                entitiesAppliedCount,
                !history.isEmpty(),
                depth,
                warnings));
    }

    private void failBeforeStart(BuildJob job, String message, String code) {
        if (job == null) {
            return;
        }
        String requestId = job.undo() ? activeUndoRequestId : null;
        undoTarget = null;
        activeUndoRequestId = null;
        List<String> warnings = safetyWarnings(job);
        recentJobs.add(new RecentJobs.Entry(
                job.id(),
                job.undo() ? "undo" : "build",
                job.dimension(),
                null,
                job.origin(),
                job.bounds(),
                job.totalUnits(),
                0,
                0,
                Map.of(),
                List.of(),
                0,
                0,
                message,
                code,
                hasUndo(),
                undoDepth(),
                job.createdAt(),
                mc.isPaused(),
                false,
                mc.isWindowActive(),
                serverPaused(),
                pauseGuard.isSuppressed(),
                warnings));
        listener.failed(new JobFailure(
                job.id(),
                message,
                code,
                requestId,
                job.origin(),
                job.bounds(),
                0,
                0,
                Map.of(),
                List.of(),
                0,
                0,
                0,
                hasUndo(),
                undoDepth(),
                warnings));
    }

    private void recordCancelledBeforeStart(BuildJob job, String note) {
        if (job.undo()) {
            // A queued undo was dropped: release its claimed target record so
            // the next undo() starts from a clean state.
            undoTarget = null;
            activeUndoRequestId = null;
        }
        recentJobs.add(new RecentJobs.Entry(
                job.id(),
                job.undo() ? "undo" : "build",
                job.dimension(),
                null,
                job.origin(),
                job.bounds(),
                job.totalUnits(),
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
        jobBlockPositions.clear();
        inFlight = false;
        cancelled = false;
        journalIncomplete = false;
        index = 0;
        dataIndex = 0;
        entityIndex = 0;
        removeIndex = 0;
        beIndex = 0;
        blockSkipped = 0;
        dataApplied = 0;
        entitiesApplied = 0;
        settleTicks = 0;
        pausedDuringJob = false;
        skipStats.clear();
        runtimeWarnings.clear();
    }

    private boolean isEntityBlockNow(BlockPos pos) {
        return mc.level != null && mc.level.getBlockState(pos).getBlock() instanceof EntityBlock;
    }

    /** True when the client has not loaded the chunk: block reads there return void air. */
    private boolean isChunkUnloaded(BlockPos pos) {
        return mc.level == null || !mc.level.getChunkSource().hasChunk(pos.getX() >> 4, pos.getZ() >> 4);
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
