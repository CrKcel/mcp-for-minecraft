package crkcel.mcpForMinecraft.client.survival;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.survival.menu.MenuKind;
import crkcel.mcpForMinecraft.client.survival.menu.MenuReport;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.network.protocol.game.ServerboundSetCarriedItemPacket;
import net.minecraft.world.entity.player.Inventory;
import net.minecraft.world.inventory.AbstractContainerMenu;
import net.minecraft.world.inventory.ContainerInput;
import net.minecraft.world.inventory.InventoryMenu;
import net.minecraft.world.inventory.Slot;
import net.minecraft.world.item.ItemStack;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Reads and manipulates the player inventory through the vanilla container click
 * protocol. Semantic slot references ("hotbar"/"main"/"armor"/"offhand"/"craft")
 * resolve against the always-open player inventory menu; while a container screen
 * (chest, furnace, …) is open only raw slot indices are accepted because the open
 * menu's layout is container-specific.
 */
public final class InventoryAdapter {
    private static final int MAX_DROP_ALL_SLOTS = 512;

    private InventoryAdapter() {
    }

    /** True while a container screen owns the player's clicks. */
    public static boolean containerScreenOpen(Minecraft mc) {
        LocalPlayer player = mc.player;
        return player != null && player.containerMenu != player.inventoryMenu;
    }

    public static JsonObject describeInventory(Minecraft mc) {
        LocalPlayer player = mc.player;
        JsonObject json = new JsonObject();
        json.addProperty("selected", player.getInventory().getSelectedSlot());
        json.add("held", itemJson(player.getInventory().getSelectedItem()));
        json.add("hotbar", section(mc, player.inventoryMenu,
                InventoryMenu.USE_ROW_SLOT_START, InventoryMenu.USE_ROW_SLOT_END));
        json.add("main", section(mc, player.inventoryMenu,
                InventoryMenu.INV_SLOT_START, InventoryMenu.INV_SLOT_END));
        JsonObject armor = new JsonObject();
        for (int slotId = InventoryMenu.ARMOR_SLOT_START; slotId < InventoryMenu.ARMOR_SLOT_END; slotId++) {
            var equipment = Inventory.EQUIPMENT_SLOT_MAPPING.get(slotId);
            String name = equipment == null ? "slot" + slotId : equipment.getName();
            armor.add(name, itemJson(player.inventoryMenu.getSlot(slotId).getItem()));
        }
        json.add("armor", armor);
        json.add("offhand", itemJson(player.inventoryMenu.getSlot(InventoryMenu.SHIELD_SLOT).getItem()));

        Map<String, Integer> counts = new LinkedHashMap<>();
        for (Slot slot : player.inventoryMenu.slots) {
            ItemStack stack = slot.getItem();
            if (!stack.isEmpty()) {
                String id = BuiltInRegistries.ITEM.getKey(stack.getItem()).toString();
                counts.merge(id, stack.getCount(), Integer::sum);
            }
        }
        JsonObject countJson = new JsonObject();
        counts.entrySet().stream()
                .sorted(Map.Entry.<String, Integer>comparingByValue().reversed())
                .forEach(entry -> countJson.addProperty(entry.getKey(), entry.getValue()));
        json.add("counts", countJson);

        if (containerScreenOpen(mc)) {
            AbstractContainerMenu menu = player.containerMenu;
            MenuKind kind = MenuKind.of(menu);
            JsonObject report = MenuReport.container(menu, kind, false, kind.title());
            JsonObject open = new JsonObject();
            open.addProperty("containerId", report.get("containerId").getAsInt());
            open.addProperty("slots", report.get("size").getAsInt());
            open.addProperty("kind", kind.id());
            open.add("roles", report.get("roles"));
            open.add("items", report.get("items"));
            JsonObject progress = MenuReport.progress(menu);
            if (progress != null) {
                open.add("progress", progress);
            }
            json.add("openContainer", open);
            json.addProperty("note",
                    "A container screen is open; address its slots with raw {slot:n} references. "
                            + "hotbar/main semantic references stay bound to the player inventory menu.");
        } else {
            json.add("openContainer", com.google.gson.JsonNull.INSTANCE);
        }
        return json;
    }

    /**
     * Runs one inventory action. Throws IllegalArgumentException with a human-readable
     * message on invalid input; the caller turns it into a protocol error.
     */
    public static JsonObject runAction(Minecraft mc, JsonObject args) {
        LocalPlayer player = mc.player;
        String action = stringArg(args, "action");
        switch (action) {
            case "select" -> {
                int hotbarIndex = intArg(args, "slot");
                if (hotbarIndex < 0 || hotbarIndex > 8) {
                    throw new IllegalArgumentException("select slot must be a hotbar index 0-8");
                }
                if (containerScreenOpen(mc)) {
                    throw new IllegalArgumentException(
                            "close the open container screen before switching the held hotbar slot");
                }
                player.getInventory().setSelectedSlot(hotbarIndex);
                player.connection.send(new ServerboundSetCarriedItemPacket(hotbarIndex));
                JsonObject result = new JsonObject();
                result.addProperty("action", "select");
                result.addProperty("selected", hotbarIndex);
                result.add("held", itemJson(player.getInventory().getSelectedItem()));
                return result;
            }
            case "swap" -> {
                int fromSlot = resolveSlot(mc, args, "slot");
                int button = intArg(args, "to");
                if (button < 0 || button > 8) {
                    throw new IllegalArgumentException("swap target must be a hotbar index 0-8");
                }
                click(mc, activeMenu(mc), fromSlot, button, ContainerInput.SWAP);
                return confirm("swap", mc, fromSlot);
            }
            case "move" -> {
                int slot = resolveSlot(mc, args, "slot");
                click(mc, activeMenu(mc), slot, 0, ContainerInput.QUICK_MOVE);
                return confirm("move", mc, slot);
            }
            case "drop" -> {
                int slot = resolveSlot(mc, args, "slot");
                boolean all = !args.has("count") || args.get("count").getAsInt() != 1;
                click(mc, activeMenu(mc), slot, all ? 1 : 0, ContainerInput.THROW);
                return confirm("drop", mc, slot);
            }
            case "dropAll" -> {
                String item = stringArg(args, "item");
                int dropped = 0;
                for (Slot slot : player.inventoryMenu.slots) {
                    if (dropped >= MAX_DROP_ALL_SLOTS) {
                        break;
                    }
                    ItemStack stack = slot.getItem();
                    if (stack.isEmpty()) {
                        continue;
                    }
                    String id = BuiltInRegistries.ITEM.getKey(stack.getItem()).toString();
                    if (!id.equals(item) && !item.equals(id.substring(id.indexOf(':') + 1))) {
                        continue;
                    }
                    click(mc, player.inventoryMenu, slot.index, 1, ContainerInput.THROW);
                    dropped++;
                }
                JsonObject result = new JsonObject();
                result.addProperty("action", "dropAll");
                result.addProperty("item", item);
                result.addProperty("stacksDropped", dropped);
                return result;
            }
            default -> throw new IllegalArgumentException(
                    "unknown inventory action '" + action + "' (select/swap/move/drop/dropAll)");
        }
    }

    private static net.minecraft.world.inventory.AbstractContainerMenu activeMenu(Minecraft mc) {
        return containerScreenOpen(mc) ? mc.player.containerMenu : mc.player.inventoryMenu;
    }

    // ------------------------------------------------------- shared click helpers

    /** Sends one vanilla container click for an arbitrary menu. */
    public static void click(Minecraft mc, AbstractContainerMenu menu, int slot, int button, ContainerInput input) {
        mc.gameMode.handleContainerInput(menu.containerId, slot, button, input, mc.player);
    }

    public static String itemId(ItemStack stack) {
        return stack.isEmpty() ? null : BuiltInRegistries.ITEM.getKey(stack.getItem()).toString();
    }

    /** Item ids may omit the "minecraft:" namespace. */
    public static String normalizeId(String id) {
        return id == null || id.indexOf(':') >= 0 ? id : "minecraft:" + id;
    }

    public static boolean matchesItem(ItemStack stack, String itemId) {
        if (stack.isEmpty() || itemId == null) {
            return false;
        }
        String id = normalizeId(itemId);
        String actual = itemId(stack);
        return id != null && id.equals(actual);
    }

    /** First player storage slot (main inventory + hotbar, not armor/offhand) holding the item. */
    public static int findPlayerItem(Minecraft mc, String itemId) {
        return findPlayerItem(mc.player.inventoryMenu, itemId);
    }

    public static int findPlayerItem(AbstractContainerMenu menu, String itemId) {
        for (int slot = InventoryMenu.INV_SLOT_START; slot < InventoryMenu.USE_ROW_SLOT_END; slot++) {
            if (slot >= menu.slots.size()) {
                break;
            }
            if (matchesItem(menu.getSlot(slot).getItem(), itemId)) {
                return slot;
            }
        }
        return -1;
    }

    /** First empty player storage slot, or -1 when the inventory is full. */
    public static int findEmptyPlayerSlot(AbstractContainerMenu menu) {
        for (int slot = InventoryMenu.INV_SLOT_START; slot < InventoryMenu.USE_ROW_SLOT_END; slot++) {
            if (slot >= menu.slots.size()) {
                break;
            }
            if (menu.getSlot(slot).getItem().isEmpty()) {
                return slot;
            }
        }
        return -1;
    }

    public static boolean isPlayerStorageSlot(int slot) {
        return slot >= InventoryMenu.INV_SLOT_START && slot < InventoryMenu.USE_ROW_SLOT_END;
    }

    /** Hotbar index 0-8 for a player storage slot, or -1 for main-inventory slots. */
    public static int hotbarIndex(int menuSlot) {
        return menuSlot >= InventoryMenu.USE_ROW_SLOT_START && menuSlot < InventoryMenu.USE_ROW_SLOT_END
                ? menuSlot - InventoryMenu.USE_ROW_SLOT_START
                : -1;
    }

    public static List<Integer> playerStorageSlots() {
        return java.util.stream.IntStream.range(InventoryMenu.INV_SLOT_START, InventoryMenu.USE_ROW_SLOT_END)
                .boxed().toList();
    }

    private static JsonObject confirm(String action, Minecraft mc, int slot) {
        JsonObject result = new JsonObject();
        result.addProperty("action", action);
        result.addProperty("slot", slot);
        result.add("held", itemJson(mc.player.getInventory().getSelectedItem()));
        return result;
    }

    /**
     * Resolves a slot reference: {"slot":n} raw index into the active menu, or
     * {"container":"hotbar"|"main"|"armor"|"offhand"|"craft","index":n} semantic
     * references into the player inventory menu.
     */
    private static int resolveSlot(Minecraft mc, JsonObject args, String key) {
        JsonElement raw = args.get(key);
        if (raw == null || raw.isJsonNull()) {
            throw new IllegalArgumentException("missing '" + key + "' slot reference");
        }
        if (raw.isJsonPrimitive() && raw.getAsJsonPrimitive().isNumber()) {
            int slot = raw.getAsInt();
            int size = activeMenu(mc).slots.size();
            if (slot < 0 || slot >= size) {
                throw new IllegalArgumentException(
                        "raw slot " + slot + " is outside the active menu (0-" + (size - 1) + ")");
            }
            return slot;
        }
        if (!raw.isJsonObject()) {
            throw new IllegalArgumentException(
                    "'" + key + "' must be a raw slot number or {container,index}");
        }
        JsonObject reference = raw.getAsJsonObject();
        String container = stringArg(reference, "container");
        boolean open = containerScreenOpen(mc);
        int index = 0;
        if (!"offhand".equals(container)) {
            index = intArg(reference, "index");
        }
        return switch (container) {
            case "hotbar" -> semantic(mc, open, InventoryMenu.USE_ROW_SLOT_START,
                    InventoryMenu.USE_ROW_SLOT_END, index, 9);
            case "main" -> semantic(mc, open, InventoryMenu.INV_SLOT_START,
                    InventoryMenu.INV_SLOT_END, index, 27);
            case "armor" -> semantic(mc, open, InventoryMenu.ARMOR_SLOT_START,
                    InventoryMenu.ARMOR_SLOT_END, index, 4);
            case "offhand" -> {
                if (open) {
                    throw new IllegalArgumentException(
                            "semantic slot references need the inventory view; use raw {slot:n} while a container is open");
                }
                yield InventoryMenu.SHIELD_SLOT;
            }
            case "craft" -> semantic(mc, open, InventoryMenu.CRAFT_SLOT_START,
                    InventoryMenu.CRAFT_SLOT_END, index, 4);
            default -> throw new IllegalArgumentException(
                    "unknown container '" + container + "' (hotbar/main/armor/offhand/craft)");
        };
    }

    private static int semantic(Minecraft mc, boolean open, int start, int end, int index, int span) {
        if (open) {
            throw new IllegalArgumentException(
                    "semantic slot references need the inventory view; use raw {slot:n} while a container is open");
        }
        if (index < 0 || index >= span) {
            throw new IllegalArgumentException("index " + index + " out of range for " + span + " slots");
        }
        int slot = start + index;
        int size = mc.player.inventoryMenu.slots.size();
        if (slot >= size) {
            throw new IllegalArgumentException("resolved slot " + slot + " exceeds the inventory menu");
        }
        return slot;
    }

    private static JsonArray section(Minecraft mc, net.minecraft.world.inventory.AbstractContainerMenu menu,
            int start, int end) {
        JsonArray array = new JsonArray();
        for (int slotId = start; slotId < end; slotId++) {
            array.add(itemJson(menu.getSlot(slotId).getItem()));
        }
        return array;
    }

    public static com.google.gson.JsonElement itemJson(ItemStack stack) {
        if (stack.isEmpty()) {
            return com.google.gson.JsonNull.INSTANCE;
        }
        JsonObject json = new JsonObject();
        json.addProperty("item", BuiltInRegistries.ITEM.getKey(stack.getItem()).toString());
        json.addProperty("count", stack.getCount());
        if (stack.isDamageableItem()) {
            json.addProperty("damage", stack.getDamageValue());
            json.addProperty("maxDamage", stack.getMaxDamage());
        }
        json.addProperty("name", stack.getHoverName().getString());
        return json;
    }

    private static String stringArg(JsonObject args, String key) {
        if (!args.has(key) || args.get(key).isJsonNull()) {
            throw new IllegalArgumentException("missing '" + key + "'");
        }
        return args.get(key).getAsString();
    }

    private static int intArg(JsonObject args, String key) {
        try {
            return args.get(key).getAsInt();
        } catch (RuntimeException e) {
            throw new IllegalArgumentException("'" + key + "' must be an integer");
        }
    }
}
