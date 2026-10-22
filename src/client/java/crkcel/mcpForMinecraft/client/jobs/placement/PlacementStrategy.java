package crkcel.mcpForMinecraft.client.jobs.placement;

import crkcel.mcpForMinecraft.client.jobs.BeSnapshot;
import crkcel.mcpForMinecraft.client.jobs.BlockSnapshot;
import crkcel.mcpForMinecraft.client.jobs.ResolvedDataOp;
import crkcel.mcpForMinecraft.client.jobs.ResolvedEntityOp;
import crkcel.mcpForMinecraft.client.jobs.ResolvedOp;
import crkcel.mcpForMinecraft.client.jobs.SkipReason;
import crkcel.mcpForMinecraft.client.jobs.SkipSample;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;

public interface PlacementStrategy {
    String id();

    boolean isAvailable();

    /** Maximum number of block ops handed to {@link #execute} per client tick. */
    int opsPerTick();

    /** How many client ticks to wait between batches (pacing for anti-cheat friendliness). */
    default int ticksPerOp() {
        return 1;
    }

    /** Maximum number of decoration ops handled per tick. */
    default int decorPerTick() {
        return 64;
    }

    void execute(List<ResolvedOp> batch, Consumer<BatchResult> done);

    default void applyData(List<ResolvedDataOp> batch, Consumer<BatchResult> done) {
        unsupported(batch.size(), done);
    }

    default void applyEntities(List<ResolvedEntityOp> batch, Consumer<BatchResult> done) {
        unsupported(batch.size(), done);
    }

    default void removeEntities(List<UUID> batch, Consumer<BatchResult> done) {
        unsupported(batch.size(), done);
    }

    default void restoreBlockEntities(List<BeSnapshot> batch, Consumer<BatchResult> done) {
        unsupported(batch.size(), done);
    }

    private static void unsupported(int size, Consumer<BatchResult> done) {
        done.accept(new BatchResult(
                size,
                "this placement strategy does not support decorations",
                0,
                Map.of(SkipReason.REJECTED, size),
                List.of()));
    }

    record BatchResult(
            int skipped,
            String note,
            int unverified,
            Map<String, Integer> reasons,
            List<SkipSample> samples,
            List<UUID> spawnedEntities,
            List<BeSnapshot> previousBlockEntities,
            List<BlockSnapshot> previousBlocks) {
        public static final BatchResult OK = new BatchResult(
                0, null, 0, Map.of(), List.of(), List.of(), List.of(), List.of());

        public BatchResult(
                int skipped,
                String note,
                int unverified,
                Map<String, Integer> reasons,
                List<SkipSample> samples) {
            this(skipped, note, unverified, reasons, samples, List.of(), List.of(), List.of());
        }

        public BatchResult(
                int skipped,
                String note,
                int unverified,
                Map<String, Integer> reasons,
                List<SkipSample> samples,
                List<UUID> spawnedEntities) {
            this(skipped, note, unverified, reasons, samples, spawnedEntities, List.of(), List.of());
        }

        public BatchResult(
                int skipped,
                String note,
                int unverified,
                Map<String, Integer> reasons,
                List<SkipSample> samples,
                List<UUID> spawnedEntities,
                List<BeSnapshot> previousBlockEntities) {
            this(skipped, note, unverified, reasons, samples, spawnedEntities, previousBlockEntities, List.of());
        }
    }
}
