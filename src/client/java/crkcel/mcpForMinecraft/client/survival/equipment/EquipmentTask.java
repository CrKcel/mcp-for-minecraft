package crkcel.mcpForMinecraft.client.survival.equipment;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.survival.InventoryAdapter;
import crkcel.mcpForMinecraft.client.survival.JsonArgs;
import crkcel.mcpForMinecraft.client.survival.SurvivalActions;
import crkcel.mcpForMinecraft.client.survival.SurvivalError;
import crkcel.mcpForMinecraft.client.survival.menu.SlotPlan;
import crkcel.mcpForMinecraft.client.survival.task.Task;
import crkcel.mcpForMinecraft.client.survival.task.TaskContext;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.resources.Identifier;
import net.minecraft.world.entity.EquipmentSlot;
import net.minecraft.world.inventory.InventoryMenu;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.state.BlockState;
import org.java_websocket.WebSocket;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Immediate equipment decisions executed as a short click plan: equip/unequip
 * armor and offhand, auto-select the best armor set, best tool for a block or
 * the best weapon. At most two clicks per tick, then the resulting state and
 * changes are reported.
 */
@SuppressWarnings("resource")
public final class EquipmentTask extends Task {
    public static final int DEFAULT_TICKS = 200;

    private enum Stage {
        CLICKS,
        SETTLE,
        DONE
    }

    private final String action;
    private final String item;
    private final String slotName;
    private final String mode;
    private final BlockState targetState;
    private final boolean dryRun;
    private final Deque<SlotPlan> clicks = new ArrayDeque<>();
    private final JsonArray changes = new JsonArray();
    private final JsonArray candidates = new JsonArray();
    private final Map<String, String> before = new LinkedHashMap<>();
    private Stage stage = Stage.CLICKS;
    private int settle = 2;
    private int pendingSelect = -1;
    private String status = "done";
    private String hint;
    private boolean businessFailure;

    public EquipmentTask(TaskContext ctx, WebSocket connection, String requestId, JsonObject message) {
        super(ctx, connection, requestId, "equipmentAction",
                ctx.ticks() + JsonArgs.bounded(message, "timeoutTicks", DEFAULT_TICKS, 300));
        Minecraft mc = ctx.mc();
        LocalPlayer player = requirePlayer(mc);
        if (player.containerMenu != player.inventoryMenu) {
            throw new SurvivalError("menu_open", "close the container screen before changing equipment");
        }
        this.action = message.has("action") && !message.get("action").isJsonNull()
                ? message.get("action").getAsString()
                : "state";
        if (!List.of("equip", "unequip", "best").contains(action)) {
            throw new SurvivalError("invalid_args", "action must be equip, unequip or best");
        }
        this.item = message.has("item") && !message.get("item").isJsonNull()
                ? InventoryAdapter.normalizeId(message.get("item").getAsString())
                : null;
        this.slotName = JsonArgs.string(message, "slot");
        this.mode = JsonArgs.string(message, "mode");
        this.targetState = resolveTarget(message);
        this.dryRun = JsonArgs.flag(message, "dryRun", false);
        captureBefore(mc);
        switch (action) {
            case "equip" -> planEquip(mc);
            case "unequip" -> planUnequip(mc);
            case "best" -> planBest(mc);
            default -> {
            }
        }
    }

    @Override
    public String describe() {
        return action + " equipment";
    }

    @Override
    public boolean tick() {
        return switch (stage) {
            case CLICKS -> clicksStage();
            case SETTLE -> settleStage();
            case DONE -> true;
        };
    }

    private boolean clicksStage() {
        Minecraft mc = ctx.mc();
        LocalPlayer player = requirePlayer(mc);
        if (player.containerMenu != player.inventoryMenu) {
            finishWith("menu_closed", false, "a container screen opened during the equipment change");
            return true;
        }
        if (!clicks.isEmpty()) {
            SlotPlan step = clicks.poll();
            InventoryAdapter.click(mc, player.inventoryMenu, step.slot(), step.button(), step.input());
            return false;
        }
        if (pendingSelect >= 0) {
            SurvivalActions.selectHotbarSlot(mc, pendingSelect);
            pendingSelect = -1;
        }
        stage = Stage.SETTLE;
        return false;
    }

    private boolean settleStage() {
        if (--settle > 0) {
            return false;
        }
        finishWith(status, !businessFailure, hint);
        return true;
    }

    private void finishWith(String status, boolean ok, String hint) {
        Minecraft mc = ctx.mc();
        LocalPlayer player = requirePlayer(mc);
        JsonObject data = new JsonObject();
        data.addProperty("status", status);
        data.addProperty("ok", ok);
        data.add("state", EquipmentService.snapshot(mc));
        data.add("changes", dryRun ? changes : actualChanges());
        data.addProperty("selectedSlot", player.getInventory().getSelectedSlot());
        data.add("candidates", candidates);
        if (hint != null) {
            data.addProperty("hint", hint);
        } else {
            data.add("hint", com.google.gson.JsonNull.INSTANCE);
        }
        sendResult(status, ok, data);
        stage = Stage.DONE;
    }

    // ---------------------------------------------------------------- plans

    private void planEquip(Minecraft mc) {
        LocalPlayer player = requirePlayer(mc);
        EquipmentSlot target = null;
        if (slotName != null) {
            target = EquipmentService.parseSlot(slotName);
            if (target == null) {
                throw new SurvivalError("invalid_args",
                        "slot must be head, chest, legs, feet, offhand or main");
            }
        }
        int source = item != null ? EquipmentService.findItem(mc, item) : -1;
        if (source < 0 && item == null) {
            if (target != null && target.isArmor()) {
                List<EquipmentService.Candidate> armor = EquipmentService.armorCandidates(mc, target);
                if (!armor.isEmpty()) {
                    source = armor.getFirst().menuSlot();
                    addCandidate(armor.getFirst(), EquipmentService.slotName(target));
                }
            } else if (target == null) {
                businessFailure = true;
                status = "no_candidate";
                hint = "pass slot and/or item to choose what to equip";
                return;
            }
        }
        if (source < 0) {
            businessFailure = true;
            status = "no_candidate";
            hint = "no matching item found in the inventory";
            return;
        }
        ItemStack stack = player.inventoryMenu.getSlot(source).getItem();
        if (target == null) {
            target = player.getEquipmentSlotForItem(stack);
        }
        if (target == EquipmentSlot.MAINHAND) {
            planSelect(source);
            return;
        }
        if (target != EquipmentSlot.OFFHAND && !target.isArmor()) {
            throw new SurvivalError("wrong_slot", "the item cannot be placed in " + slotName);
        }
        int targetSlot = target == EquipmentSlot.OFFHAND
                ? InventoryMenu.SHIELD_SLOT
                : EquipmentService.armorMenuSlot(target);
        if (targetSlot < 0 || !player.inventoryMenu.getSlot(targetSlot).mayPlace(stack)) {
            throw new SurvivalError("wrong_slot",
                    "the item cannot be placed in the " + EquipmentService.slotName(target) + " slot");
        }
        if (source == targetSlot) {
            hint = "that item is already in the requested slot";
            return;
        }
        if (!dryRun) {
            queueSwap(source, targetSlot);
        }
        addChange(EquipmentService.slotName(target), player.inventoryMenu.getSlot(targetSlot).getItem(), stack);
    }

    private void planUnequip(Minecraft mc) {
        LocalPlayer player = requirePlayer(mc);
        EquipmentSlot target = slotName != null ? EquipmentService.parseSlot(slotName) : null;
        if (slotName != null && target == null) {
            throw new SurvivalError("invalid_args", "slot must be head, chest, legs, feet or offhand");
        }
        if (target == null) {
            for (EquipmentSlot candidate : List.of(EquipmentSlot.HEAD, EquipmentSlot.CHEST,
                    EquipmentSlot.LEGS, EquipmentSlot.FEET, EquipmentSlot.OFFHAND)) {
                if (!player.getItemBySlot(candidate).isEmpty()) {
                    target = candidate;
                    break;
                }
            }
        }
        if (target == null || target == EquipmentSlot.MAINHAND) {
            businessFailure = true;
            status = "no_candidate";
            hint = "no equipped armor or offhand item to remove";
            return;
        }
        ItemStack equipped = player.getItemBySlot(target);
        if (equipped.isEmpty()) {
            businessFailure = true;
            status = "no_candidate";
            hint = "that equipment slot is already empty";
            return;
        }
        int sourceSlot = target == EquipmentSlot.OFFHAND
                ? InventoryMenu.SHIELD_SLOT
                : EquipmentService.armorMenuSlot(target);
        int empty = InventoryAdapter.findEmptyPlayerSlot(player.inventoryMenu);
        if (empty < 0) {
            businessFailure = true;
            status = "inventory_full";
            hint = "no empty inventory slot to move the item into";
            return;
        }
        if (!dryRun) {
            clicks.add(SlotPlan.pickup(sourceSlot));
            clicks.add(SlotPlan.pickup(empty));
        }
        addChange(EquipmentService.slotName(target), equipped, ItemStack.EMPTY);
    }

    private void planBest(Minecraft mc) {
        if (mode == null || !List.of("armor", "tool", "weapon").contains(mode)) {
            throw new SurvivalError("invalid_args", "mode must be armor, tool or weapon");
        }
        switch (mode) {
            case "armor" -> planBestArmor(mc);
            case "tool" -> planBestTool(mc);
            default -> planBestWeapon(mc);
        }
    }

    private void planBestArmor(Minecraft mc) {
        LocalPlayer player = requirePlayer(mc);
        for (EquipmentSlot slot : List.of(EquipmentSlot.HEAD, EquipmentSlot.CHEST,
                EquipmentSlot.LEGS, EquipmentSlot.FEET)) {
            ItemStack current = player.getItemBySlot(slot);
            double currentScore = current.isEmpty() ? 0 : EquipmentScoring.armorScore(current, slot);
            List<EquipmentService.Candidate> armor = EquipmentService.armorCandidates(mc, slot);
            for (EquipmentService.Candidate candidate : armor) {
                addCandidate(candidate, EquipmentService.slotName(slot));
            }
            if (armor.isEmpty()) {
                continue;
            }
            EquipmentService.Candidate best = armor.getFirst();
            if (best.score() <= currentScore) {
                continue;
            }
            int targetSlot = EquipmentService.armorMenuSlot(slot);
            if (!dryRun) {
                queueSwap(best.menuSlot(), targetSlot);
            }
            addChange(EquipmentService.slotName(slot), current, best.stack());
        }
        if (changes.isEmpty()) {
            hint = "already wearing the best armor in the inventory";
        }
    }

    private void planBestTool(Minecraft mc) {
        if (targetState == null) {
            throw new SurvivalError("invalid_args", "best tool needs targetBlock or targetPos");
        }
        LocalPlayer player = requirePlayer(mc);
        List<EquipmentService.Candidate> tools = new ArrayList<>();
        for (int i = InventoryMenu.INV_SLOT_START; i < InventoryMenu.USE_ROW_SLOT_END; i++) {
            ItemStack stack = player.inventoryMenu.getSlot(i).getItem();
            if (!stack.isEmpty()) {
                tools.add(new EquipmentService.Candidate(i, stack.copy(),
                        EquipmentScoring.toolScore(stack, targetState)));
            }
        }
        tools.sort((a, b) -> Double.compare(b.score(), a.score()));
        for (int i = 0; i < Math.min(5, tools.size()); i++) {
            addCandidate(tools.get(i), "tool");
        }
        if (tools.isEmpty() || tools.getFirst().score() <= 0) {
            businessFailure = true;
            status = "no_candidate";
            hint = "no tool in the inventory";
            return;
        }
        planSelect(tools.getFirst().menuSlot());
    }

    private void planBestWeapon(Minecraft mc) {
        EquipmentService.Candidate best = EquipmentService.bestWeapon(mc);
        LocalPlayer player = requirePlayer(mc);
        List<EquipmentService.Candidate> weapons = new ArrayList<>();
        for (int i = InventoryMenu.INV_SLOT_START; i < InventoryMenu.USE_ROW_SLOT_END; i++) {
            ItemStack stack = player.inventoryMenu.getSlot(i).getItem();
            if (!stack.isEmpty()) {
                double score = EquipmentScoring.weaponScore(stack);
                if (score > Double.NEGATIVE_INFINITY) {
                    weapons.add(new EquipmentService.Candidate(i, stack.copy(), score));
                }
            }
        }
        weapons.sort((a, b) -> Double.compare(b.score(), a.score()));
        for (int i = 0; i < Math.min(5, weapons.size()); i++) {
            addCandidate(weapons.get(i), "weapon");
        }
        if (best == null) {
            businessFailure = true;
            status = "no_candidate";
            hint = "no weapon in the inventory";
            return;
        }
        planSelect(best.menuSlot());
    }

    private void planSelect(int sourceSlot) {
        LocalPlayer player = requirePlayer(ctx.mc());
        ItemStack chosen = player.inventoryMenu.getSlot(sourceSlot).getItem();
        ItemStack held = player.getInventory().getSelectedItem();
        if (!java.util.Objects.equals(InventoryAdapter.itemId(chosen), InventoryAdapter.itemId(held))) {
            addChange("held", held, chosen);
        }
        int hotbar = InventoryAdapter.hotbarIndex(sourceSlot);
        if (hotbar >= 0) {
            if (!dryRun) {
                pendingSelect = hotbar;
            }
            return;
        }
        int selected = player.getInventory().getSelectedSlot();
        if (!dryRun) {
            clicks.add(SlotPlan.swap(sourceSlot, selected));
            pendingSelect = selected;
        }
    }

    // --------------------------------------------------------------- helpers

    private void queueSwap(int source, int target) {
        clicks.add(SlotPlan.pickup(source));
        clicks.add(SlotPlan.pickup(target));
        clicks.add(SlotPlan.pickup(source));
    }

    private void captureBefore(Minecraft mc) {
        LocalPlayer player = requirePlayer(mc);
        for (EquipmentSlot slot : List.of(EquipmentSlot.HEAD, EquipmentSlot.CHEST,
                EquipmentSlot.LEGS, EquipmentSlot.FEET, EquipmentSlot.OFFHAND)) {
            ItemStack stack = player.getItemBySlot(slot);
            before.put(EquipmentService.slotName(slot), InventoryAdapter.itemId(stack));
        }
        before.put("held", InventoryAdapter.itemId(player.getInventory().getSelectedItem()));
    }

    private JsonArray actualChanges() {
        LocalPlayer player = requirePlayer(ctx.mc());
        JsonArray result = new JsonArray();
        for (EquipmentSlot slot : List.of(EquipmentSlot.HEAD, EquipmentSlot.CHEST,
                EquipmentSlot.LEGS, EquipmentSlot.FEET, EquipmentSlot.OFFHAND)) {
            String name = EquipmentService.slotName(slot);
            String afterId = InventoryAdapter.itemId(player.getItemBySlot(slot));
            addActual(result, name, before.get(name), afterId, player.getItemBySlot(slot));
        }
        String heldAfter = InventoryAdapter.itemId(player.getInventory().getSelectedItem());
        addActual(result, "held", before.get("held"), heldAfter,
                player.getInventory().getSelectedItem());
        return result;
    }

    private static void addActual(JsonArray array, String slot, String beforeId, String afterId,
            ItemStack afterStack) {
        if (java.util.Objects.equals(beforeId, afterId)) {
            return;
        }
        JsonObject change = new JsonObject();
        change.addProperty("slot", slot);
        change.addProperty("before", beforeId);
        change.add("after", InventoryAdapter.itemJson(afterStack));
        array.add(change);
    }

    private void addCandidate(EquipmentService.Candidate candidate, String slot) {
        JsonObject json = new JsonObject();
        json.addProperty("slot", candidate.menuSlot());
        json.addProperty("item", InventoryAdapter.itemId(candidate.stack()));
        json.addProperty("name", candidate.stack().getHoverName().getString());
        json.addProperty("forSlot", slot);
        json.addProperty("score", Math.round(candidate.score() * 10.0) / 10.0);
        candidates.add(json);
    }

    private void addChange(String slot, ItemStack beforeStack, ItemStack afterStack) {
        JsonObject change = new JsonObject();
        change.addProperty("slot", slot);
        change.add("before", InventoryAdapter.itemJson(beforeStack));
        change.add("after", InventoryAdapter.itemJson(afterStack));
        changes.add(change);
    }

    private BlockState resolveTarget(JsonObject message) {
        if (message.has("targetPos") && message.get("targetPos").isJsonArray()) {
            JsonArray pos = message.getAsJsonArray("targetPos");
            if (pos.size() != 3) {
                throw new SurvivalError("invalid_args", "'targetPos' must have exactly 3 entries");
            }
            BlockPos blockPos = new BlockPos(pos.get(0).getAsInt(), pos.get(1).getAsInt(),
                    pos.get(2).getAsInt());
            var level = ctx.mc().level;
            if (level == null) {
                throw new SurvivalError("no_world", "no world is loaded");
            }
            return level.getBlockState(blockPos);
        }
        if (message.has("targetBlock") && !message.get("targetBlock").isJsonNull()) {
            return blockState(message.get("targetBlock").getAsString());
        }
        return null;
    }

    private static LocalPlayer requirePlayer(Minecraft mc) {
        LocalPlayer player = mc.player;
        if (player == null) {
            throw new SurvivalError("no_world", "no world is loaded");
        }
        return player;
    }

    private static BlockState blockState(String itemId) {
        Identifier id = Identifier.tryParse(InventoryAdapter.normalizeId(itemId));
        if (id == null) {
            throw new SurvivalError("invalid_args", "unknown targetBlock '" + itemId + "'");
        }
        Block block = BuiltInRegistries.BLOCK.getValue(id);
        return block.defaultBlockState();
    }
}
