package crkcel.mcpForMinecraft.client.jobs;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.net.McpWebSocketServer;
import net.minecraft.core.BlockPos;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class JobProtocolTest {
    @Test
    void addOriginWritesCoordinatesOrNull() {
        JsonObject target = new JsonObject();
        JobProtocol.addOrigin(target, new BlockPos(1, -2, 3));
        JsonArray origin = target.getAsJsonArray("origin");
        assertEquals(3, origin.size());
        assertEquals(1, origin.get(0).getAsInt());
        assertEquals(-2, origin.get(1).getAsInt());
        assertEquals(3, origin.get(2).getAsInt());

        JsonObject empty = new JsonObject();
        JobProtocol.addOrigin(empty, null);
        assertTrue(empty.get("origin").isJsonNull());
    }

    @Test
    void addBoundsAndUndoBoundsUseDifferentKeys() {
        JsonObject target = new JsonObject();
        JobBounds bounds = new JobBounds(1, 2, 3, 4, 5, 6);
        JobProtocol.addBounds(target, bounds);
        JobProtocol.addUndoBounds(target, bounds);
        assertEquals(1, target.getAsJsonObject("bbox").get("minX").getAsInt());
        assertEquals(6, target.getAsJsonObject("undoBbox").get("maxZ").getAsInt());

        JsonObject empty = new JsonObject();
        JobProtocol.addBounds(empty, null);
        JobProtocol.addUndoBounds(empty, null);
        assertTrue(empty.get("bbox").isJsonNull());
        assertTrue(empty.get("undoBbox").isJsonNull());
    }

    @Test
    void addWarningsAlwaysEmitsAnArray() {
        JsonObject target = new JsonObject();
        JobProtocol.addWarnings(target, null);
        assertEquals(0, target.getAsJsonArray("warnings").size());

        JsonObject withWarnings = new JsonObject();
        JobProtocol.addWarnings(withWarnings, List.of("a", "b"));
        assertEquals(2, withWarnings.getAsJsonArray("warnings").size());
    }

    @Test
    void addSkipStatsSortsReasonsAndSerializesSamples() {
        JsonObject target = new JsonObject();
        JobProtocol.addSkipStats(target,
                Map.of("out_of_world", 2, "noop", 1),
                List.of(new SkipSample("noop", 1, 2, 3, "minecraft:stone", "detail")),
                4);

        JsonObject reasons = target.getAsJsonObject("skipReasons");
        List<String> keys = new ArrayList<>(reasons.keySet());
        assertEquals(List.of("noop", "out_of_world"), keys);
        assertEquals(1, reasons.get("noop").getAsInt());
        assertEquals(2, reasons.get("out_of_world").getAsInt());

        JsonArray samples = target.getAsJsonArray("skippedSamples");
        assertEquals(1, samples.size());
        assertEquals("detail", samples.get(0).getAsJsonObject().get("detail").getAsString());
        assertEquals(4, target.get("unverified").getAsInt());
    }

    @Test
    void addSkipStatsToleratesNullCollections() {
        JsonObject target = new JsonObject();
        JobProtocol.addSkipStats(target, null, null, 0);
        assertEquals(0, target.getAsJsonObject("skipReasons").size());
        assertEquals(0, target.getAsJsonArray("skippedSamples").size());
    }

    @Test
    void buildJobTotalUnitsIncludesRemoveEntitiesAndProtocolIsCurrent() {
        assertEquals(19, McpWebSocketServer.PROTOCOL);
        UUID id1 = UUID.randomUUID();
        UUID id2 = UUID.randomUUID();
        BuildJob job = new BuildJob(
                "j_1",
                "minecraft:overworld",
                List.of(),
                List.of(),
                List.of(),
                List.of(id1, id2),
                List.of(),
                false,
                null,
                null,
                null,
                0L);
        assertEquals(2, job.totalUnits());
        assertEquals(List.of(id1, id2), job.removeEntities());
    }
}
