package crkcel.mcpForMinecraft.client.jobs.placement;

import crkcel.mcpForMinecraft.client.jobs.ResolvedOp;
import crkcel.mcpForMinecraft.client.jobs.SkipSample;

import java.util.List;
import java.util.Map;
import java.util.function.Consumer;

public interface PlacementStrategy {
    String id();

    boolean isAvailable();

    /** Maximum number of ops handed to {@link #execute} per client tick. */
    int opsPerTick();

    /** How many client ticks to wait between batches (pacing for anti-cheat friendliness). */
    default int ticksPerOp() {
        return 1;
    }

    void execute(List<ResolvedOp> batch, Consumer<BatchResult> done);

    record BatchResult(
            int skipped,
            String note,
            int unverified,
            Map<String, Integer> reasons,
            List<SkipSample> samples) {
        public static final BatchResult OK = new BatchResult(0, null, 0, Map.of(), List.of());
    }
}
