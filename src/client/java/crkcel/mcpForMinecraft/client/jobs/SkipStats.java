package crkcel.mcpForMinecraft.client.jobs;

import crkcel.mcpForMinecraft.client.jobs.placement.PlacementStrategy;
import crkcel.mcpForMinecraft.client.util.Blocks;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Bounded skip-reason counts and samples for one batch or one job. */
public final class SkipStats {
    private static final int MAX_TOTAL_SAMPLES = 20;
    private static final int MAX_PER_REASON = 5;

    private final Map<String, Integer> counts = new LinkedHashMap<>();
    private final List<SkipSample> samples = new ArrayList<>();
    private final Map<String, Integer> sampledPerReason = new HashMap<>();

    public void add(String reason, ResolvedOp op, String detail) {
        counts.merge(reason, 1, Integer::sum);
        int sampled = sampledPerReason.getOrDefault(reason, 0);
        if (samples.size() < MAX_TOTAL_SAMPLES && sampled < MAX_PER_REASON) {
            sampledPerReason.put(reason, sampled + 1);
            samples.add(new SkipSample(
                    reason,
                    op.pos().getX(),
                    op.pos().getY(),
                    op.pos().getZ(),
                    Blocks.stringify(op.state()),
                    detail));
        }
    }

    public void merge(PlacementStrategy.BatchResult result) {
        for (Map.Entry<String, Integer> entry : result.reasons().entrySet()) {
            counts.merge(entry.getKey(), entry.getValue(), Integer::sum);
        }
        for (SkipSample sample : result.samples()) {
            int sampled = sampledPerReason.getOrDefault(sample.reason(), 0);
            if (samples.size() < MAX_TOTAL_SAMPLES && sampled < MAX_PER_REASON) {
                sampledPerReason.put(sample.reason(), sampled + 1);
                samples.add(sample);
            }
        }
    }

    public void clear() {
        counts.clear();
        samples.clear();
        sampledPerReason.clear();
    }

    public int total() {
        int total = 0;
        for (int count : counts.values()) {
            total += count;
        }
        return total;
    }

    public Map<String, Integer> counts() {
        return Map.copyOf(counts);
    }

    public List<SkipSample> samples() {
        return List.copyOf(samples);
    }

    public PlacementStrategy.BatchResult toBatchResult(String note) {
        return new PlacementStrategy.BatchResult(total(), note, 0, Map.copyOf(counts), List.copyOf(samples));
    }
}
