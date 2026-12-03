package crkcel.mcpForMinecraft.client.world;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class QueryRequestsTest {
    private static JsonObject json(String text) {
        return JsonParser.parseString(text).getAsJsonObject();
    }

    private static TerrainSampler.Request terrain(String text) {
        return QueryRequests.parseTerrainRequest(json(text));
    }

    private static QueryRequests.QueryException failure(String text) {
        return assertThrows(QueryRequests.QueryException.class, () -> terrain(text));
    }

    @Test
    void terrainDefaultsAreApplied() {
        TerrainSampler.Request request = terrain("{\"from\":[0,0],\"to\":[15,15]}");
        assertEquals(0, request.x1());
        assertEquals(0, request.z1());
        assertEquals(15, request.x2());
        assertEquals(15, request.z2());
        assertEquals(0, request.step());
        assertEquals(TerrainSampler.DEFAULT_SAMPLES, request.maxSamples());
        assertTrue(request.includeBiome());
        assertEquals(TerrainSampler.DEFAULT_SCAN_DEPTH, request.maxScanDepth());
    }

    @Test
    void terrainNormalizesReversedCorners() {
        TerrainSampler.Request request = terrain("{\"from\":[15,9],\"to\":[-2,0]}");
        assertEquals(-2, request.x1());
        assertEquals(0, request.z1());
        assertEquals(15, request.x2());
        assertEquals(9, request.z2());
    }

    @Test
    void terrainClampsOptionalParameters() {
        TerrainSampler.Request request = terrain(
                "{\"from\":[0,0],\"to\":[15,15],\"maxSamples\":1,\"maxScanDepth\":9999,\"includeBiome\":false}");
        assertEquals(64, request.maxSamples());
        assertEquals(256, request.maxScanDepth());
        assertFalse(request.includeBiome());

        TerrainSampler.Request step = terrain(
                "{\"from\":[0,0],\"to\":[15,15],\"step\":99999}");
        assertEquals(TerrainSampler.MAX_STEP, step.step());
    }

    @Test
    void terrainRejectsMalformedRegions() {
        assertEquals("invalid_region", failure("{\"to\":[15,15]}").code);
        assertEquals("invalid_region", failure("{\"from\":[0],\"to\":[15,15]}").code);
        assertEquals("invalid_region", failure("{\"from\":[0,0,0],\"to\":[15,15]}").code);
        assertEquals("invalid_region", failure(
                "{\"from\":[30000001,0],\"to\":[15,15]}").code);
        assertEquals("invalid_region", failure(
                "{\"from\":[0,0],\"to\":[0,-30000001]}").code);
    }

    @Test
    void terrainRejectsOversizedAreas() {
        QueryRequests.QueryException error = failure("{\"from\":[0,0],\"to\":[4096,4096]}");
        assertEquals("area_too_large", error.code);
    }

    @Test
    void terrainMapsSamplingOverflowToTooManySamples() {
        QueryRequests.QueryException error = failure(
                "{\"from\":[0,0],\"to\":[99,99],\"step\":1,\"maxSamples\":64}");
        assertEquals("too_many_samples", error.code);
    }

    @Test
    void chunkSpanLimitsAreInclusive() {
        // 65536 / 16 = 4096 chunks per axis is exactly the maximum.
        QueryRequests.validateChunkSpan(0, 65535, 0, 65535);

        QueryRequests.QueryException xSpan = assertThrows(QueryRequests.QueryException.class,
                () -> QueryRequests.validateChunkSpan(0, 65536, 0, 0));
        assertEquals("span_too_large", xSpan.code);

        QueryRequests.QueryException zSpan = assertThrows(QueryRequests.QueryException.class,
                () -> QueryRequests.validateChunkSpan(0, 0, 0, 65536));
        assertEquals("span_too_large", zSpan.code);
    }
}
