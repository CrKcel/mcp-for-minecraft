package crkcel.mcpForMinecraft.client.world;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class TerrainSamplerPlanTest {
    private static TerrainSampler.Request request(
            int x1, int z1, int x2, int z2, int step, int maxSamples) {
        return new TerrainSampler.Request(x1, z1, x2, z2, step, maxSamples, true, 96);
    }

    @Test
    void autoStepKeepsSquareAreasUnderTheSampleBudget() {
        TerrainSampler.Plan plan = TerrainSampler.plan(request(0, 0, 63, 63, 0, 1000));
        assertEquals(3, plan.step());
        assertEquals(22, plan.width());
        assertEquals(22, plan.depth());
        assertEquals(484, plan.samples());
        assertEquals(63, plan.sampledToX(0));
        assertEquals(63, plan.sampledToZ(0));
    }

    @Test
    void explicitStepIsRespected() {
        TerrainSampler.Plan plan = TerrainSampler.plan(request(0, 0, 63, 63, 4, 1000));
        assertEquals(4, plan.step());
        assertEquals(16, plan.width());
        assertEquals(16, plan.depth());
        assertEquals(256, plan.samples());
    }

    @Test
    void explicitStepFailsWhenItExceedsTheSampleBudget() {
        IllegalArgumentException error = assertThrows(IllegalArgumentException.class,
                () -> TerrainSampler.plan(request(0, 0, 63, 63, 1, 100)));
        assertTrue(error.getMessage().contains("maximum is 100"), error.getMessage());
    }

    @Test
    void maxSamplesIsClampedToAtLeastSixtyFour() {
        TerrainSampler.Plan plan = TerrainSampler.plan(request(0, 0, 7, 7, 0, 1));
        assertEquals(1, plan.step());
        assertEquals(64, plan.samples());
    }

    @Test
    void stepIsClampedToTheMaximum() {
        TerrainSampler.Plan plan = TerrainSampler.plan(request(0, 0, 0, 0, 99_999, 1000));
        assertEquals(TerrainSampler.MAX_STEP, plan.step());
        assertEquals(1, plan.samples());
    }

    @Test
    void autoStepHandlesNonSquareAreas() {
        TerrainSampler.Plan plan = TerrainSampler.plan(request(0, 0, 99, 9, 0, 100));
        assertEquals(4, plan.step());
        assertEquals(25, plan.width());
        assertEquals(3, plan.depth());
        assertTrue(plan.samples() <= 100);
        assertEquals(96, plan.sampledToX(0));
        assertEquals(8, plan.sampledToZ(0));
    }

    @Test
    void autoStepHandlesNegativeOrigins() {
        TerrainSampler.Plan plan = TerrainSampler.plan(request(-10, -10, 10, 10, 5, 1000));
        assertEquals(5, plan.step());
        assertEquals(5, plan.width());
        assertEquals(5, plan.depth());
        assertEquals(10, plan.sampledToX(-10));
        assertEquals(10, plan.sampledToZ(-10));
    }

    @Test
    void unreachableBudgetsFail() {
        IllegalArgumentException error = assertThrows(IllegalArgumentException.class,
                () -> TerrainSampler.plan(request(0, 0, 100_000, 100_000, 0, 64)));
        assertTrue(error.getMessage().contains("too large to sample"), error.getMessage());
    }
}
