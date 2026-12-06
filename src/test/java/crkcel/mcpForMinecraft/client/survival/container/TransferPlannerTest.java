package crkcel.mcpForMinecraft.client.survival.container;

import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class TransferPlannerTest {
    private static TransferPlanner.SlotView player(int slot, String item, int count) {
        return new TransferPlanner.SlotView(slot, item, count, 64, true, false);
    }

    private static TransferPlanner.SlotView container(int slot, String item, int count) {
        return new TransferPlanner.SlotView(slot, item, count, 64, false, false);
    }

    private static final List<TransferPlanner.SlotView> INVENTORY = List.of(
            player(9, "minecraft:cobblestone", 64),
            player(10, null, 0),
            player(11, "minecraft:bread", 5));
    private static final List<TransferPlanner.SlotView> CHEST = List.of(
            container(0, null, 0),
            container(1, "minecraft:cobblestone", 60),
            container(2, "minecraft:bread", 10));

    @Test
    void depositsTheRequestedAmountAndMergesFirst() {
        List<TransferPlanner.SlotView> slots = concat(INVENTORY, CHEST);
        TransferPlanner.Plan plan = TransferPlanner.plan(slots, TransferPlanner.Direction.DEPOSIT,
                null, null, "minecraft:cobblestone", 32, 200, (_, _) -> true);
        assertEquals(32, plan.requested());
        assertEquals(32, plan.planned());
        assertFalse(plan.noSpace());
        assertEquals(2, plan.moves().getFirst().allocations().size());
        assertEquals(1, plan.moves().getFirst().allocations().getFirst().slot());
        assertEquals(4, plan.moves().getFirst().allocations().getFirst().amount());
        assertEquals(0, plan.moves().getFirst().allocations().get(1).slot());
        assertEquals(28, plan.moves().getFirst().allocations().get(1).amount());
    }

    @Test
    void depositsAWholeStackWhenNoCountIsGiven() {
        List<TransferPlanner.SlotView> slots = concat(
                List.of(player(9, "minecraft:cobblestone", 32)), List.of(container(0, null, 0)));
        TransferPlanner.Plan plan = TransferPlanner.plan(slots, TransferPlanner.Direction.DEPOSIT,
                null, null, null, null, 200, (_, _) -> true);
        assertEquals(32, plan.requested());
        assertEquals(32, plan.planned());
        assertEquals(32, plan.moves().getFirst().allocations().getFirst().amount());
    }

    @Test
    void withdrawsFromTheContainerIntoThePlayerInventory() {
        List<TransferPlanner.SlotView> slots = concat(INVENTORY, CHEST);
        TransferPlanner.Plan plan = TransferPlanner.plan(slots, TransferPlanner.Direction.WITHDRAW,
                null, null, "minecraft:bread", null, 200, (_, _) -> true);
        assertEquals(10, plan.planned());
        assertEquals(2, plan.moves().getFirst().sourceSlot());
    }

    @Test
    void autoTransferSkipsResultSlots() {
        List<TransferPlanner.SlotView> slots = List.of(
                player(9, "minecraft:iron_ore", 8),
                new TransferPlanner.SlotView(0, null, 0, 64, false, false),
                new TransferPlanner.SlotView(2, "minecraft:iron_ingot", 3, 64, false, true));
        TransferPlanner.Plan plan = TransferPlanner.plan(slots, TransferPlanner.Direction.DEPOSIT,
                null, null, "minecraft:iron_ore", null, 200, (_, _) -> true);
        assertEquals(8, plan.planned());
        assertEquals(0, plan.moves().getFirst().allocations().getFirst().slot());
        assertTrue(plan.skipped().stream().anyMatch(skip -> skip.slot() == 2));
    }

    @Test
    void reportsNoSpaceWhenTargetsAreFull() {
        List<TransferPlanner.SlotView> slots = List.of(
                player(9, "minecraft:cobblestone", 64),
                container(0, "minecraft:dirt", 64));
        TransferPlanner.Plan plan = TransferPlanner.plan(slots, TransferPlanner.Direction.DEPOSIT,
                null, null, "minecraft:cobblestone", 32, 200, (_, _) -> true);
        assertEquals(0, plan.planned());
        assertTrue(plan.noSpace());
    }

    @Test
    void capsTheAmountToTheClickBudget() {
        List<TransferPlanner.SlotView> slots = List.of(
                player(9, "minecraft:cobblestone", 64),
                container(0, null, 0),
                container(1, null, 0),
                container(2, null, 0),
                container(3, null, 0));
        TransferPlanner.Plan plan = TransferPlanner.plan(slots, TransferPlanner.Direction.DEPOSIT,
                null, null, "minecraft:cobblestone", 2304, 50, (_, _) -> true);
        assertTrue(plan.capped());
        assertEquals(48, plan.requested());
        assertTrue(plan.estimatedClicks() <= 50);
    }

    @Test
    void explicitSlotsUseTheOppositeSideAsDefaultTarget() {
        List<TransferPlanner.SlotView> slots = concat(INVENTORY, CHEST);
        TransferPlanner.Plan plan = TransferPlanner.plan(slots, TransferPlanner.Direction.EXPLICIT,
                List.of(9), null, "minecraft:cobblestone", 4, 200, (_, _) -> true);
        assertEquals(4, plan.planned());
        assertTrue(plan.moves().getFirst().allocations().stream()
                .allMatch(allocation -> allocation.slot() < 9));
    }

    @Test
    void incompatibleStacksDoNotMerge() {
        List<TransferPlanner.SlotView> slots = List.of(
                player(9, "minecraft:cobblestone", 64),
                container(0, "minecraft:cobblestone", 63),
                container(1, null, 0));
        TransferPlanner.Plan plan = TransferPlanner.plan(slots, TransferPlanner.Direction.DEPOSIT,
                null, null, "minecraft:cobblestone", 2, 200, (_, _) -> false);
        assertEquals(2, plan.planned());
        assertEquals(1, plan.moves().getFirst().allocations().getFirst().slot());
    }

    private static List<TransferPlanner.SlotView> concat(List<TransferPlanner.SlotView> a,
            List<TransferPlanner.SlotView> b) {
        return java.util.stream.Stream.concat(a.stream(), b.stream()).toList();
    }
}
