package crkcel.mcpForMinecraft.client.world;

import org.junit.jupiter.api.Test;

import java.util.List;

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

    @Test
    void detectLayersFindsOverhangAndCaveSurfaces() {
        // y = 60..72:
        // solid at 60..62 (cave floor at 62), air at 63..66 (gap=4), solid at 67..68 (bridge at 68),
        // air at 69..70 (gap=2), solid at 71..72 (overhang roof at 72)
        boolean[] solid = new boolean[13];
        int[] ids = new int[13];
        for (int i : new int[]{0, 1, 2, 7, 8, 11, 12}) {
            solid[i] = true;
            ids[i] = i;
        }
        List<TerrainSampler.SurfaceLayer> layers = TerrainSampler.detectLayers(solid, ids, 60, 4);
        assertEquals(3, layers.size());
        // Top overhang surface: y=72, open sky (NO_VALUE ceiling), gap=0
        assertEquals(72, layers.getFirst().groundY());
        assertEquals(TerrainSampler.NO_VALUE, layers.get(0).ceilingY());
        assertEquals(0, layers.get(0).gapHeight());
        // Middle bridge surface: y=68, ceiling at 71, gap=2 (y=69,70)
        assertEquals(68, layers.get(1).groundY());
        assertEquals(71, layers.get(1).ceilingY());
        assertEquals(2, layers.get(1).gapHeight());
        // Lower cave floor: y=62, ceiling at 67, gap=4 (y=63..66)
        assertEquals(62, layers.get(2).groundY());
        assertEquals(67, layers.get(2).ceilingY());
        assertEquals(4, layers.get(2).gapHeight());
    }
}
