package crkcel.mcpForMinecraft.client.survival.menu;

import net.minecraft.world.inventory.ContainerInput;

/**
 * One container click in a task plan: the raw menu slot, the mouse button and
 * the vanilla click mode. Tasks execute at most one per client tick so the
 * server never sees machine-gun clicks.
 */
public record SlotPlan(int slot, int button, ContainerInput input, String note) {
    public static SlotPlan pickup(int slot) {
        return new SlotPlan(slot, 0, ContainerInput.PICKUP, "pickup");
    }

    public static SlotPlan placeOne(int slot) {
        return new SlotPlan(slot, 1, ContainerInput.PICKUP, "place_one");
    }

    public static SlotPlan swap(int slot, int hotbarIndex) {
        return new SlotPlan(slot, hotbarIndex, ContainerInput.SWAP, "swap_hotbar");
    }
}
