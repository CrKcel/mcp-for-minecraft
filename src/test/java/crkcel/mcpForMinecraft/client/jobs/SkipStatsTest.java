package crkcel.mcpForMinecraft.client.jobs;

import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.jobs.placement.PlacementStrategy;
import net.minecraft.core.BlockPos;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class SkipStatsTest {
    @Test
    void countsAccumulateAndSamplesKeepDetail() {
        SkipStats stats = new SkipStats();
        stats.addDecor(SkipReason.NOOP, new BlockPos(1, 2, 3), "already matches");
        stats.addDecor(SkipReason.NOOP, new BlockPos(4, 5, 6), null);
        stats.add(SkipReason.NOT_IN_WORLD, new BlockPos(7, 8, 9), "minecraft:stone", null);

        assertEquals(3, stats.total());
        assertEquals(Map.of(SkipReason.NOOP, 2, SkipReason.NOT_IN_WORLD, 1), stats.counts());

        List<SkipSample> samples = stats.samples();
        assertEquals(3, samples.size());
        assertEquals("already matches", samples.get(0).detail());
        assertEquals("minecraft:stone", samples.get(2).block());
    }

    @Test
    void samplesAreCappedPerReason() {
        SkipStats stats = new SkipStats();
        for (int i = 0; i < 10; i++) {
            stats.addDecor(SkipReason.REJECTED, new BlockPos(i, 0, 0), null);
        }
        assertEquals(10, stats.total());
        assertEquals(5, stats.samples().size());
    }

    @Test
    void samplesAreCappedInTotal() {
        SkipStats stats = new SkipStats();
        for (int reason = 0; reason < 5; reason++) {
            for (int i = 0; i < 5; i++) {
                stats.addDecor("reason-" + reason, new BlockPos(i, 0, 0), null);
            }
        }
        assertEquals(25, stats.total());
        assertEquals(20, stats.samples().size());
    }

    @Test
    void mergeFoldsBatchCountsAndSamples() {
        SkipStats stats = new SkipStats();
        PlacementStrategy.BatchResult result = new PlacementStrategy.BatchResult(
                3,
                "partial",
                2,
                Map.of(SkipReason.OUT_OF_WORLD, 3),
                List.of(
                        new SkipSample(SkipReason.OUT_OF_WORLD, 0, 0, 0, "minecraft:stone", null),
                        new SkipSample(SkipReason.OUT_OF_WORLD, 1, 0, 0, "minecraft:stone", null)));
        stats.merge(result);

        assertEquals(3, stats.total());
        assertEquals(Map.of(SkipReason.OUT_OF_WORLD, 3), stats.counts());
        assertEquals(2, stats.samples().size());
    }

    @Test
    void mergeRespectsTheSampleCaps() {
        SkipStats stats = new SkipStats();
        stats.merge(new PlacementStrategy.BatchResult(
                6, null, 0, Map.of(SkipReason.REJECTED, 6),
                List.of(
                        new SkipSample(SkipReason.REJECTED, 0, 0, 0, null, null),
                        new SkipSample(SkipReason.REJECTED, 1, 0, 0, null, null),
                        new SkipSample(SkipReason.REJECTED, 2, 0, 0, null, null),
                        new SkipSample(SkipReason.REJECTED, 3, 0, 0, null, null),
                        new SkipSample(SkipReason.REJECTED, 4, 0, 0, null, null),
                        new SkipSample(SkipReason.REJECTED, 5, 0, 0, null, null))));
        assertEquals(6, stats.total());
        assertEquals(5, stats.samples().size());
    }

    @Test
    void clearResetsEverything() {
        SkipStats stats = new SkipStats();
        stats.addDecor(SkipReason.NOOP, new BlockPos(0, 0, 0), null);
        stats.clear();
        assertEquals(0, stats.total());
        assertTrue(stats.counts().isEmpty());
        assertTrue(stats.samples().isEmpty());
    }

    @Test
    void toBatchResultCarriesTotalsAndNote() {
        SkipStats stats = new SkipStats();
        stats.addDecor(SkipReason.NOOP, new BlockPos(0, 0, 0), "detail");
        PlacementStrategy.BatchResult result = stats.toBatchResult("note");
        assertEquals(1, result.skipped());
        assertEquals("note", result.note());
        assertEquals(0, result.unverified());
        assertEquals(Map.of(SkipReason.NOOP, 1), result.reasons());
        assertEquals(1, result.samples().size());
    }

    @Test
    void sampleJsonOmitsNullFields() {
        JsonObject json = new SkipSample("noop", 1, 2, 3, null, null).toJson();
        assertEquals("noop", json.get("reason").getAsString());
        assertFalse(json.has("block"));
        assertFalse(json.has("detail"));
    }
}
