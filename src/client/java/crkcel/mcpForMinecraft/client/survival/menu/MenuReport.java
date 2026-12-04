package crkcel.mcpForMinecraft.client.survival.menu;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.survival.InventoryAdapter;
import net.minecraft.world.entity.player.Inventory;
import net.minecraft.world.inventory.AbstractContainerMenu;
import net.minecraft.world.inventory.AbstractFurnaceMenu;
import net.minecraft.world.inventory.InventoryMenu;
import net.minecraft.world.inventory.Slot;
import net.minecraft.world.item.ItemStack;

/**
 * Read model for an open container menu: slot classification, slot roles and
 * furnace progress. Slots are addressed by their raw position in
 * {@code menu.slots}; semantic player-inventory references stay available in
 * {@code manage_inventory} while no container is open.
 */
public final class MenuReport {
    private MenuReport() {
    }

    public static JsonObject container(AbstractContainerMenu menu, MenuKind kind, boolean openedByTool,
            String title) {
        JsonObject json = new JsonObject();
        json.addProperty("kind", kind.id());
        json.addProperty("title", title == null ? kind.title() : title);
        json.addProperty("containerId", menu.containerId);
        json.addProperty("size", menu.slots.size());
        int playerSlots = 0;
        int emptySlots = 0;
        JsonArray items = new JsonArray();
        for (int i = 0; i < menu.slots.size(); i++) {
            Slot slot = menu.getSlot(i);
            if (isPlayerSlot(slot)) {
                playerSlots++;
                continue;
            }
            ItemStack stack = slot.getItem();
            if (stack.isEmpty()) {
                emptySlots++;
                continue;
            }
            JsonObject entry = itemEntry(stack);
            entry.addProperty("slot", i);
            entry.addProperty("section", "container");
            entry.addProperty("index", slot.getContainerSlot());
            items.add(entry);
        }
        json.addProperty("playerSlots", playerSlots);
        json.addProperty("emptySlots", emptySlots);
        json.addProperty("openedByTool", openedByTool);
        json.add("roles", roles(kind, menu));
        json.add("items", items);
        return json;
    }

    public static JsonObject roles(MenuKind kind, AbstractContainerMenu menu) {
        JsonObject roles = new JsonObject();
        switch (kind) {
            case FURNACE, BLAST_FURNACE, SMOKER -> {
                roles.addProperty("ingredient", 0);
                roles.addProperty("fuel", 1);
                roles.addProperty("result", 2);
            }
            case ANVIL, GRINDSTONE -> {
                roles.addProperty("input", 0);
                roles.addProperty("additional", 1);
                roles.addProperty("result", 2);
            }
            case ENCHANTING_TABLE -> {
                roles.addProperty("item", 0);
                roles.addProperty("lapis", 1);
            }
            case MERCHANT -> {
                roles.addProperty("payment1", 0);
                roles.addProperty("payment2", 1);
                roles.addProperty("result", 2);
            }
            case CRAFTING -> {
                roles.addProperty("result", 0);
                roles.addProperty("grid", "1-" + containerSlotCount(menu));
            }
            case INVENTORY -> {
                roles.addProperty("result", InventoryMenu.RESULT_SLOT);
                roles.addProperty("grid", InventoryMenu.CRAFT_SLOT_START + "-" + (InventoryMenu.CRAFT_SLOT_END - 1));
                roles.addProperty("armor", InventoryMenu.ARMOR_SLOT_START + "-" + (InventoryMenu.ARMOR_SLOT_END - 1));
                roles.addProperty("main", InventoryMenu.INV_SLOT_START + "-" + (InventoryMenu.INV_SLOT_END - 1));
                roles.addProperty("hotbar", InventoryMenu.USE_ROW_SLOT_START + "-" + (InventoryMenu.USE_ROW_SLOT_END - 1));
                roles.addProperty("offhand", InventoryMenu.SHIELD_SLOT);
            }
            default -> {
                int slots = containerSlotCount(menu);
                if (slots > 0) {
                    roles.addProperty("container", "0-" + (slots - 1));
                }
            }
        }
        return roles;
    }

    /** Furnace burn/cook progress as 0-1 floats; null for other menus. */
    public static JsonObject progress(AbstractContainerMenu menu) {
        if (!(menu instanceof AbstractFurnaceMenu furnace)) {
            return null;
        }
        JsonObject progress = new JsonObject();
        progress.addProperty("lit", furnace.isLit());
        progress.addProperty("burn", round(furnace.getLitProgress()));
        progress.addProperty("cook", round(furnace.getBurnProgress()));
        return progress;
    }

    /** True when the raw menu slot points at the player's own inventory. */
    public static boolean isPlayerSlot(Slot slot) {
        return slot.container instanceof Inventory;
    }

    /** True for output-only slots that automatic transfer must not withdraw from. */
    public static boolean isResultSlot(MenuKind kind, int slot) {
        return switch (kind) {
            case FURNACE, BLAST_FURNACE, SMOKER, ANVIL, GRINDSTONE, MERCHANT -> slot == 2;
            case CRAFTING, INVENTORY -> slot == 0;
            default -> false;
        };
    }

    public static int containerSlotCount(AbstractContainerMenu menu) {
        int count = 0;
        for (Slot slot : menu.slots) {
            if (!isPlayerSlot(slot)) {
                count++;
            }
        }
        return count;
    }

    private static JsonObject itemEntry(ItemStack stack) {
        JsonObject entry = new JsonObject();
        var element = InventoryAdapter.itemJson(stack);
        if (!element.isJsonObject()) {
            return entry;
        }
        entry = element.getAsJsonObject().deepCopy();
        return entry;
    }

    private static double round(double value) {
        return Math.round(value * 100.0) / 100.0;
    }
}
