package crkcel.mcpForMinecraft.client.jobs;

import crkcel.mcpForMinecraft.client.jobs.placement.PlacementStrategy;
import crkcel.mcpForMinecraft.client.jobs.placement.StrategyDetector;
import net.minecraft.client.Minecraft;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;

/** Drives one build job at a time from the client tick loop. */
public final class JobExecutor {
    public interface Listener {
        void accepted(BuildJob job, String strategy, int invalidOps);

        void progress(String jobId, int done, int total);

        void completed(String jobId, int placed, int skipped, long millis, boolean undoAvailable, String note);

        void failed(String jobId, String message);

        void undoCompleted(int restored, int skipped, String note);
    }

    private final Minecraft mc;
    private final Listener listener;
    private final UndoJournal journal = new UndoJournal();
    private final Deque<BuildJob> queue = new ArrayDeque<>();

    private BuildJob current;
    private PlacementStrategy strategy;
    private int index;
    private int skipped;
    private int paceCounter;
    private boolean inFlight;
    private boolean cancelled;
    private long startedAt;
    private long lastProgressAt;

    public JobExecutor(Minecraft mc, Listener listener) {
        this.mc = mc;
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
            queue.clear();
            found = true;
        } else {
            found = queue.removeIf(job -> job.id.equals(jobId));
        }
        if (current != null && (jobId == null || current.id.equals(jobId))) {
            cancelled = true;
            found = true;
            if (!inFlight) {
                finish("cancelled");
            }
        }
        return found;
    }

    public boolean undo() {
        if (isBusy() || journal.isEmpty()) {
            return false;
        }
        List<ResolvedOp> ops = new ArrayList<>(journal.size());
        for (UndoJournal.Entry entry : journal.entries()) {
            ops.add(new ResolvedOp(entry.pos(), entry.state()));
        }
        queue.add(new BuildJob("undo-" + System.currentTimeMillis(), ops, true));
        return true;
    }

    public boolean hasUndo() {
        return !journal.isEmpty();
    }

    public String currentJobId() {
        return current == null ? null : current.id;
    }

    public int currentDone() {
        return index;
    }

    public int currentTotal() {
        return current == null ? 0 : current.ops.size();
    }

    public String currentStrategy() {
        return strategy == null ? null : strategy.id();
    }

    public int queued() {
        return queue.size();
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
        if (index >= current.ops.size()) {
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
            listener.failed(failedJob.id, "no placement strategy available (requires singleplayer, op level 2, or creative mode)");
            return;
        }
        if (!current.undo) {
            journal.begin();
        }
        index = 0;
        skipped = 0;
        cancelled = false;
        inFlight = false;
        paceCounter = 0;
        startedAt = System.currentTimeMillis();
        lastProgressAt = startedAt;
        listener.accepted(current, strategy.id(), 0);
        listener.progress(current.id, 0, current.ops.size());
    }

    private void step() {
        int budget = Math.max(1, strategy.opsPerTick());
        int end = Math.min(index + budget, current.ops.size());
        List<ResolvedOp> batch = current.ops.subList(index, end);
        if (!current.undo && mc.level != null) {
            for (ResolvedOp op : batch) {
                journal.record(op.pos(), mc.level.getBlockState(op.pos()));
            }
        }
        index = end;
        inFlight = true;
        BuildJob job = current;
        try {
            strategy.execute(batch, result -> {
                inFlight = false;
                if (result != null) {
                    skipped += Math.max(0, result.skipped());
                }
                if (cancelled) {
                    finish("cancelled");
                } else {
                    maybeProgress();
                }
            });
        } catch (RuntimeException e) {
            inFlight = false;
            current = null;
            listener.failed(job.id, "placement error: " + e.getMessage());
        }
    }

    private void maybeProgress() {
        long now = System.currentTimeMillis();
        if (now - lastProgressAt >= 250 || index >= current.ops.size()) {
            lastProgressAt = now;
            listener.progress(current.id, index, current.ops.size());
        }
    }

    private void finish(String note) {
        BuildJob job = current;
        if (job == null) {
            return;
        }
        int total = job.ops.size();
        int placed = Math.max(0, index - skipped);
        long millis = System.currentTimeMillis() - startedAt;
        current = null;
        strategy = null;
        inFlight = false;
        cancelled = false;
        index = 0;
        if (job.undo) {
            journal.clear();
            listener.undoCompleted(placed, skipped, note);
        } else {
            listener.completed(job.id, placed, skipped, millis, !journal.isEmpty(), note);
        }
    }
}
