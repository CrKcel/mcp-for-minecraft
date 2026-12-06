package crkcel.mcpForMinecraft.client.survival.equipment;

import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.survival.InventoryAdapter;
import crkcel.mcpForMinecraft.client.survival.SurvivalActions;
import crkcel.mcpForMinecraft.client.survival.SurvivalError;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.world.entity.EquipmentSlot;
import net.minecraft.world.inventory.InventoryMenu;
import net.minecraft.world.inventory.Slot;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.block.state.BlockState;

import java.util.ArrayList;
import java.util.List;

/**
 * Reads and scores the player's equipment. Click execution lives in
 * {@link EquipmentTask}; this class is the read model plus candidate selection.
 */
public final class EquipmentService {
    public record Candidate(int menuSlot, ItemStack stack, double score) {
    }

    private EquipmentService() {
    }

    public static JsonObject state(Minecraft mc, String requestId) {
        JsonObject result = SurvivalActions.actionResult(requestId, "equipmentState");
        result.addProperty("status", "state");
        result.add("state", snapshot(mc));
        return result;
    }

    public static JsonObject snapshot(Minecraft mc) {
        LocalPlayer player = requirePlayer(mc);
        JsonObject state = new JsonObject();
        JsonObject armor = new JsonObject();
        for (EquipmentSlot slot : List.of(EquipmentSlot.HEAD, EquipmentSlot.CHEST,
                EquipmentSlot.LEGS, EquipmentSlot.FEET)) {
            armor.add(slotName(slot), InventoryAdapter.itemJson(player.getItemBySlot(slot)));
        }
        state.add("armor", armor);
        state.add("offhand", InventoryAdapter.itemJson(player.getItemBySlot(EquipmentSlot.OFFHAND)));
        state.add("held", InventoryAdapter.itemJson(player.getInventory().getSelectedItem()));
        state.addProperty("selectedSlot", player.getInventory().getSelectedSlot());
        state.addProperty("armorPoints", player.getArmorValue());
        return state;
    }

    private static LocalPlayer requirePlayer(Minecraft mc) {
        LocalPlayer player = mc.player;
        if (player == null) {
            throw new SurvivalError("no_world", "no world is loaded");
        }
        return player;
    }

    /** Menu slot (5-8) for an armor equipment slot. */
    public static int armorMenuSlot(EquipmentSlot slot) {
        int armorIndex = switch (slot) {
            case HEAD -> 3;
            case CHEST -> 2;
            case LEGS -> 1;
            case FEET -> 0;
            default -> -1;
        };
        return armorIndex < 0 ? -1 : InventoryMenu.ARMOR_SLOT_START + armorIndex;
    }

    public static String slotName(EquipmentSlot slot) {
        return switch (slot) {
            case HEAD -> "head";
            case CHEST -> "chest";
            case LEGS -> "legs";
            case FEET -> "feet";
            case OFFHAND -> "offhand";
            default -> "main";
        };
    }

    public static EquipmentSlot parseSlot(String name) {
        if (name == null) {
            return null;
        }
        return switch (name) {
            case "head" -> EquipmentSlot.HEAD;
            case "chest" -> EquipmentSlot.CHEST;
            case "legs" -> EquipmentSlot.LEGS;
            case "feet" -> EquipmentSlot.FEET;
            case "offhand" -> EquipmentSlot.OFFHAND;
            case "main" -> EquipmentSlot.MAINHAND;
            default -> null;
        };
    }

    /** All inventory armor candidates for one slot, best first. */
    public static List<Candidate> armorCandidates(Minecraft mc, EquipmentSlot slot) {
        LocalPlayer player = requirePlayer(mc);
        List<Candidate> candidates = new ArrayList<>();
        for (int i = InventoryMenu.INV_SLOT_START; i < InventoryMenu.USE_ROW_SLOT_END; i++) {
            Slot menuSlot = player.inventoryMenu.getSlot(i);
            ItemStack stack = menuSlot.getItem();
            if (stack.isEmpty()) {
                continue;
            }
            if (player.getEquipmentSlotForItem(stack) != slot) {
                continue;
            }
            double score = EquipmentScoring.armorScore(stack, slot);
            if (score > 0) {
                candidates.add(new Candidate(i, stack.copy(), score));
            }
        }
        candidates.sort((a, b) -> Double.compare(b.score(), a.score()));
        return candidates;
    }

    /** Best tool for a block state across the whole inventory. */
    public static Candidate bestTool(Minecraft mc, BlockState target) {
        LocalPlayer player = requirePlayer(mc);
        Candidate best = null;
        for (int i = InventoryMenu.INV_SLOT_START; i < InventoryMenu.USE_ROW_SLOT_END; i++) {
            ItemStack stack = player.inventoryMenu.getSlot(i).getItem();
            if (stack.isEmpty()) {
                continue;
            }
            double score = EquipmentScoring.toolScore(stack, target);
            if (best == null || score > best.score()) {
                best = new Candidate(i, stack.copy(), score);
            }
        }
        return best;
    }

    /** Best weapon across the inventory, or null when nothing has attack damage. */
    public static Candidate bestWeapon(Minecraft mc) {
        LocalPlayer player = requirePlayer(mc);
        Candidate best = null;
        for (int i = InventoryMenu.INV_SLOT_START; i < InventoryMenu.USE_ROW_SLOT_END; i++) {
            ItemStack stack = player.inventoryMenu.getSlot(i).getItem();
            if (stack.isEmpty()) {
                continue;
            }
            double score = EquipmentScoring.weaponScore(stack);
            if (score == Double.NEGATIVE_INFINITY) {
                continue;
            }
            if (best == null || score > best.score()) {
                best = new Candidate(i, stack.copy(), score);
            }
        }
        return best;
    }

    /** First inventory slot holding the item id, optionally restricted to a section predicate. */
    public static int findItem(Minecraft mc, String itemId) {
        if (itemId == null) {
            return -1;
        }
        LocalPlayer player = requirePlayer(mc);
        for (int i = InventoryMenu.INV_SLOT_START; i < InventoryMenu.USE_ROW_SLOT_END; i++) {
            if (InventoryAdapter.matchesItem(player.inventoryMenu.getSlot(i).getItem(), itemId)) {
                return i;
            }
        }
        if (InventoryAdapter.matchesItem(player.inventoryMenu.getSlot(InventoryMenu.SHIELD_SLOT).getItem(), itemId)) {
            return InventoryMenu.SHIELD_SLOT;
        }
        return -1;
    }
}
