package crkcel.mcpForMinecraft.client.jobs;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import net.minecraft.core.BlockPos;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class RecentJobsTest {
    private static RecentJobs.Entry entry(String jobId) {
        return RecentJobs.Entry.builder().jobId(jobId).build();
    }

    @Test
    void historyIsBoundedToMaxEntries() {
        RecentJobs jobs = new RecentJobs();
        for (int i = 0; i < RecentJobs.MAX_ENTRIES + 5; i++) {
            jobs.add(entry("job-" + i));
        }
        assertEquals(RecentJobs.MAX_ENTRIES, jobs.size());
        List<RecentJobs.Entry> recent = jobs.recent(RecentJobs.MAX_ENTRIES);
        assertEquals("job-" + (RecentJobs.MAX_ENTRIES + 4), recent.get(0).jobId());
        assertEquals("job-5", recent.get(recent.size() - 1).jobId());
    }

    @Test
    void recentReturnsNewestFirstAndClampsTheLimit() {
        RecentJobs jobs = new RecentJobs();
        for (int i = 0; i < 5; i++) {
            jobs.add(entry("job-" + i));
        }
        List<RecentJobs.Entry> two = jobs.recent(2);
        assertEquals(2, two.size());
        assertEquals("job-4", two.get(0).jobId());
        assertEquals("job-3", two.get(1).jobId());

        assertEquals(1, jobs.recent(0).size());
        assertEquals(1, jobs.recent(-3).size());
        assertEquals(5, jobs.recent(1_000).size());
    }

    @Test
    void clearEmptiesTheHistory() {
        RecentJobs jobs = new RecentJobs();
        jobs.add(entry("job-1"));
        jobs.clear();
        assertEquals(0, jobs.size());
        assertTrue(jobs.recent(10).isEmpty());
    }

    @Test
    void jsonOmitsAbsentOptionalValuesAsNullAndKeepsDefaults() {
        JsonObject json = entry("job-1").toJson();
        assertEquals("job-1", json.get("jobId").getAsString());
        assertEquals("build", json.get("kind").getAsString());
        assertEquals("unknown", json.get("dimension").getAsString());
        assertEquals("completed", json.get("status").getAsString());
        assertTrue(json.get("strategy").isJsonNull());
        assertTrue(json.get("origin").isJsonNull());
        assertTrue(json.get("bbox").isJsonNull());
        assertTrue(json.get("note").isJsonPrimitive());
        assertEquals("", json.get("note").getAsString());
        assertEquals(0, json.getAsJsonObject("skipReasons").size());
        assertEquals(0, json.getAsJsonArray("skippedSamples").size());
        assertEquals(0, json.getAsJsonArray("warnings").size());
    }

    @Test
    void jsonSerializesOriginBoundsReasonsAndSamples() {
        RecentJobs.Entry entry = RecentJobs.Entry.builder()
                .jobId("job-9")
                .kind("build")
                .dimension("minecraft:overworld")
                .strategy("direct")
                .origin(new BlockPos(4, 5, 6))
                .bounds(new JobBounds(1, 2, 3, 4, 5, 6))
                .skipReasons(Map.of("noop", 2, "out_of_world", 1))
                .skippedSamples(List.of(new SkipSample("noop", 1, 2, 3, "minecraft:stone", null)))
                .warnings(List.of("watch out"))
                .build();

        JsonObject json = entry.toJson();
        assertEquals("direct", json.get("strategy").getAsString());

        JsonArray origin = json.getAsJsonArray("origin");
        assertEquals(3, origin.size());
        assertEquals(4, origin.get(0).getAsInt());
        assertEquals(5, origin.get(1).getAsInt());
        assertEquals(6, origin.get(2).getAsInt());

        JsonObject bbox = json.getAsJsonObject("bbox");
        assertEquals(1, bbox.get("minX").getAsInt());
        assertEquals(6, bbox.get("maxZ").getAsInt());

        JsonObject reasons = json.getAsJsonObject("skipReasons");
        List<String> keys = new ArrayList<>(reasons.keySet());
        assertEquals(List.of("noop", "out_of_world"), keys);
        assertEquals(2, reasons.get("noop").getAsInt());

        JsonArray samples = json.getAsJsonArray("skippedSamples");
        assertEquals(1, samples.size());
        assertEquals("noop", samples.get(0).getAsJsonObject().get("reason").getAsString());

        assertEquals("watch out", json.getAsJsonArray("warnings").get(0).getAsString());
    }
}
