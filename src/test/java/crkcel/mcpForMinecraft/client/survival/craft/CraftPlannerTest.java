package crkcel.mcpForMinecraft.client.survival.craft;

import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

class CraftPlannerTest {
    @Test
    void batchesRoundUpAndKeepAtLeastOneBatch() {
        assertEquals(2, CraftPlanner.batches(8, 4));
        assertEquals(1, CraftPlanner.batches(1, 4));
        assertEquals(3, CraftPlanner.batches(9, 4));
        assertEquals(0, CraftPlanner.batches(1, 0));
        assertEquals(8, CraftPlanner.produced(2, 4));
    }

    @Test
    void tableIsRequiredBeyondThe2x2Grid() {
        assertFalse(CraftPlanner.usesTable(2, 2, 4));
        assertFalse(CraftPlanner.usesTable(1, 2, 2));
        assertTrue(CraftPlanner.usesTable(3, 3, 9));
        assertTrue(CraftPlanner.usesTable(3, 1, 3));
        assertTrue(CraftPlanner.usesTable(-1, -1, 5));
    }

    @Test
    void choosePrefersUnlockedCraftableInventoryRecipes() {
        List<CraftPlanner.Choice> choices = List.of(
                new CraftPlanner.Choice(9, "minecraft:stick", 4, false, false, true),
                new CraftPlanner.Choice(5, "minecraft:stick", 4, true, true, false),
                new CraftPlanner.Choice(3, "minecraft:stick", 4, true, true, true),
                new CraftPlanner.Choice(1, "minecraft:stick", 4, true, false, true),
                new CraftPlanner.Choice(2, "minecraft:planks", 4, true, true, true));
        CraftPlanner.Choice best = CraftPlanner.choose(choices, "minecraft:stick");
        assertEquals(3, best.displayId());
    }

    @Test
    void chooseBreaksTiesByDisplayIdAndSkipsOtherItems() {
        List<CraftPlanner.Choice> choices = List.of(
                new CraftPlanner.Choice(7, "minecraft:stick", 4, false, false, false),
                new CraftPlanner.Choice(6, "minecraft:stick", 4, false, false, false));
        assertEquals(6, CraftPlanner.choose(choices, "minecraft:stick").displayId());
        assertNull(CraftPlanner.choose(choices, "minecraft:torch"));
    }
}
