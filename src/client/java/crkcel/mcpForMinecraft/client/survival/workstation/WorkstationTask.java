package crkcel.mcpForMinecraft.client.survival.workstation;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.survival.InventoryAdapter;
import crkcel.mcpForMinecraft.client.survival.JsonArgs;
import crkcel.mcpForMinecraft.client.survival.SurvivalActions;
import crkcel.mcpForMinecraft.client.survival.SurvivalError;
import crkcel.mcpForMinecraft.client.survival.menu.MenuSession;
import crkcel.mcpForMinecraft.client.survival.menu.SlotPlan;
import crkcel.mcpForMinecraft.client.survival.task.Task;
import crkcel.mcpForMinecraft.client.survival.task.TaskContext;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.Registries;
import net.minecraft.network.protocol.game.ServerboundRenameItemPacket;
import net.minecraft.world.inventory.AbstractContainerMenu;
import net.minecraft.world.inventory.AnvilMenu;
import net.minecraft.world.inventory.EnchantmentMenu;
import net.minecraft.world.inventory.GrindstoneMenu;
import net.minecraft.world.inventory.Slot;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.enchantment.ItemEnchantments;
import org.java_websocket.WebSocket;

import java.util.ArrayDeque;
import java.util.Deque;
import java.util.List;

/**
 * Anvil / enchanting table / grindstone flow. Item placement, renaming,
 * enchantment selection and result pickup all run through the shared
 * {@link MenuSession}; every tick performs at most one container click.
 */
@SuppressWarnings("resource")
public final class WorkstationTask extends Task {
    public static final int DEFAULT_TICKS = 200;

    private enum Stage {
        ENSURE_MENU,
        SETUP,
        CLICKS,
        PREPARE,
        RESULT,
        TAKE,
        CLOSE,
        DONE
    }

    private final String station;
    private final BlockPos pos;
    private final JsonElement baseArg;
    private final JsonElement additionArg;
    private final String name;
    private final String itemId;
    private final int lapis;
    private final Integer option;
    private final JsonElement itemsArg;
    private final boolean take;
    private final boolean keepOpen;

    private Stage stage = Stage.ENSURE_MENU;
    private final Deque<SlotPlan> clicks = new ArrayDeque<>();
    private AbstractContainerMenu menu;
    private int waitTicks;
    private int closeWait;
    private boolean renamed;
    private JsonObject pending;
    private boolean openedByTool;
    private ItemStack lastResult = ItemStack.EMPTY;
    private JsonArray lastEnchanted = new JsonArray();
    private boolean takeClicked;
    private String beforeEnchantSignature = "";

    public WorkstationTask(TaskContext ctx, WebSocket connection, String requestId, JsonObject message) {
        super(ctx, connection, requestId, "workstation",
                ctx.ticks() + JsonArgs.bounded(message, "timeoutTicks", DEFAULT_TICKS, 600));
        this.station = requireStation(JsonArgs.string(message, "station"));
        this.pos = message.has("pos") && message.get("pos").isJsonArray() ? ctx.blockPos(message) : null;
        this.baseArg = message.get("base");
        this.additionArg = message.get("addition");
        this.name = JsonArgs.string(message, "name");
        this.itemId = message.has("item") && !message.get("item").isJsonNull()
                ? InventoryAdapter.normalizeId(message.get("item").getAsString())
                : null;
        this.lapis = Math.clamp(JsonArgs.intOr(message, "lapis", 3), 1, 3);
        this.option = message.has("option") && message.get("option").isJsonPrimitive()
                ? message.get("option").getAsInt()
                : null;
        if (option != null && (option < 1 || option > 3)) {
            throw new SurvivalError("invalid_args", "option must be 1, 2 or 3");
        }
        this.itemsArg = message.get("items");
        this.take = JsonArgs.flag(message, "take", true);
        this.keepOpen = JsonArgs.flag(message, "keepOpen", false);
    }

    private static String requireStation(String station) {
        if (station == null) {
            throw new SurvivalError("invalid_args", "station must be anvil, enchanting_table or grindstone");
        }
        return switch (station) {
            case "anvil" -> "anvil";
            case "enchanting_table", "enchant" -> "enchanting_table";
            case "grindstone" -> "grindstone";
            default -> throw new SurvivalError("invalid_args",
                    "station must be anvil, enchanting_table or grindstone");
        };
    }

    @Override
    public String describe() {
        return "using " + station;
    }

    @Override
    public boolean tick() {
        return switch (stage) {
            case ENSURE_MENU -> ensureMenu();
            case SETUP -> setup();
            case CLICKS -> runClicks();
            case PREPARE -> prepare();
            case RESULT -> resultStage();
            case TAKE -> takeStage();
            case CLOSE -> closeStage();
            case DONE -> true;
        };
    }

    private boolean ensureMenu() {
        Minecraft mc = ctx.mc();
        LocalPlayer player = requirePlayer(mc);
        MenuSession session = ctx.menu();
        if (session.isOpen()) {
            AbstractContainerMenu current = session.current(mc);
            if (current != null && expected(current)) {
                this.menu = current;
                this.openedByTool = session.openedByTool();
                stage = Stage.SETUP;
                return false;
            }
            finish("wrong_menu", hint("the open screen is not the requested workstation"));
            return true;
        }
        if (session.isOpening()) {
            return false;
        }
        if (session.failureCode() != null) {
            String code = session.failureCode();
            String failureHint = session.failureHint();
            session.reset();
            finish(code, hint(failureHint));
            return true;
        }
        if (player.containerMenu != player.inventoryMenu) {
            if (expected(player.containerMenu)) {
                session.adopt(mc);
                this.menu = player.containerMenu;
                this.openedByTool = false;
                stage = Stage.SETUP;
                return false;
            }
            finish("wrong_menu", hint("another container screen is open; close it first"));
            return true;
        }
        if (pos == null) {
            finish("no_menu",
                    hint("no workstation screen is open; pass pos to open the anvil/enchanting table/grindstone"));
            return true;
        }
        session.beginBlock(mc, pos, SurvivalActions.faceTowardPlayer(mc, pos), ctx.ticks(), 80);
        return false;
    }

    private boolean setup() {
        Minecraft mc = ctx.mc();
        LocalPlayer player = requirePlayer(mc);
        boolean missing;
        switch (station) {
            case "anvil" -> {
                missing = moveArg(menu, 0, baseArg) || moveArg(menu, 1, additionArg);
                stage = Stage.CLICKS;
            }
            case "enchanting_table" -> {
                missing = false;
                if (itemId != null) {
                    missing = queueMoveMissing(menu, 0, itemId, 1);
                }
                int lapisAvailable = countItem(player);
                if (lapisAvailable > 0) {
                    missing |= queueMoveMissing(menu, 1, "minecraft:lapis_lazuli",
                            Math.min(lapis, lapisAvailable));
                }
                stage = Stage.CLICKS;
            }
            case "grindstone" -> {
                missing = false;
                if (itemsArg != null && itemsArg.isJsonArray()) {
                    JsonArray items = itemsArg.getAsJsonArray();
                    for (int i = 0; i < items.size() && i < 2; i++) {
                        JsonElement element = items.get(i);
                        if (element.isJsonPrimitive() && element.getAsJsonPrimitive().isString()) {
                            missing |= queueMoveMissing(menu, i,
                                    InventoryAdapter.normalizeId(element.getAsString()), 1);
                        }
                    }
                }
                stage = Stage.CLICKS;
            }
            default -> {
                finish("failed", hint("unsupported station"));
                return true;
            }
        }
        if (missing) {
            finish("missing_materials", hint("the requested item is not in the inventory"));
            return true;
        }
        if (clicks.isEmpty()) {
            stage = Stage.PREPARE;
            waitTicks = 2;
            return false;
        }
        return false;
    }

    /** Queues a string item argument into an input slot; numeric/omitted args leave the slot as-is. */
    private boolean moveArg(AbstractContainerMenu menu, int target, JsonElement arg) {
        if (arg == null || arg.isJsonNull() || !arg.isJsonPrimitive() || !arg.getAsJsonPrimitive().isString()) {
            return false;
        }
        return queueMoveMissing(menu, target, InventoryAdapter.normalizeId(arg.getAsString()), 1);
    }

    private boolean runClicks() {
        if (menuGone()) {
            finish("menu_closed", hint("the workstation screen closed during the operation"));
            return true;
        }
        if (!clicks.isEmpty()) {
            SlotPlan step = clicks.poll();
            if (step.slot() >= 0 && step.slot() < menu.slots.size()) {
                InventoryAdapter.click(ctx.mc(), menu, step.slot(), step.button(), step.input());
            }
            return false;
        }
        stage = Stage.PREPARE;
        waitTicks = 2;
        return false;
    }

    private boolean prepare() {
        Minecraft mc = ctx.mc();
        if (menuGone()) {
            finish("menu_closed", hint("the workstation screen closed before the result was ready"));
            return true;
        }
        if (!renamed && name != null && menu instanceof AnvilMenu anvil) {
            anvil.setItemName(name);
            requirePlayer(mc).connection.send(new ServerboundRenameItemPacket(name));
            renamed = true;
            waitTicks = 2;
            return false;
        }
        if (waitTicks-- > 0) {
            return false;
        }
        stage = Stage.RESULT;
        return false;
    }

    private boolean resultStage() {
        if (menuGone()) {
            finish("menu_closed", hint("the workstation screen closed before the result was read"));
            return true;
        }
        if (menu instanceof AnvilMenu anvil) {
            return anvilResult(anvil);
        }
        if (menu instanceof EnchantmentMenu enchantment) {
            return enchantResult(enchantment);
        }
        if (menu instanceof GrindstoneMenu) {
            return grindstoneResult();
        }
        finish("wrong_menu", hint("unexpected workstation menu"));
        return true;
    }

    private boolean anvilResult(AnvilMenu anvil) {
        LocalPlayer player = requirePlayer(ctx.mc());
        ItemStack result = menu.getSlot(AnvilMenu.RESULT_SLOT).getItem();
        int cost = anvil.getCost();
        JsonObject data = baseData();
        data.addProperty("levelCost", cost);
        data.addProperty("playerLevels", player.experienceLevel);
        data.add("result", resultJson(result));
        data.add("slots", roles());
        if (result.isEmpty()) {
            finish("no_result", false, data,
                    "the two items cannot be combined or repaired; nothing was taken");
            return true;
        }
        if (take) {
            if (cost > player.experienceLevel && !player.isCreative()) {
                finish("insufficient_levels", false, data,
                        "not enough XP levels to take the anvil result");
                return true;
            }
            lastResult = result.copy();
            InventoryAdapter.click(ctx.mc(), menu, AnvilMenu.RESULT_SLOT, 0,
                    net.minecraft.world.inventory.ContainerInput.QUICK_MOVE);
            waitTicks = 2;
            stage = Stage.TAKE;
            return false;
        }
        data.addProperty("taken", false);
        data.addProperty("openedByTool", openedByTool);
        finish("done", true, data, null);
        return true;
    }

    private boolean enchantResult(EnchantmentMenu enchantment) {
        Minecraft mc = ctx.mc();
        LocalPlayer player = requirePlayer(mc);
        int[] costs = enchantment.costs;
        int lapisAvailable = countItem(player);
        ItemStack lapisSlot = menu.getSlot(1).getItem();
        if (InventoryAdapter.matchesItem(lapisSlot, "minecraft:lapis_lazuli")) {
            lapisAvailable += lapisSlot.getCount();
        }
        JsonObject data = baseData();
        JsonArray offers = new JsonArray();
        for (int i = 0; i < 3; i++) {
            JsonObject offer = new JsonObject();
            offer.addProperty("option", i + 1);
            offer.addProperty("levelCost", costs[i]);
            offer.addProperty("lapisCost", i + 1);
            if (costs[i] <= 0) {
                offer.add("clue", com.google.gson.JsonNull.INSTANCE);
                offer.addProperty("available", false);
            } else {
                String clue = clue(enchantment, i);
                if (clue == null) {
                    offer.add("clue", com.google.gson.JsonNull.INSTANCE);
                } else {
                    offer.addProperty("clue", clue);
                }
                offer.addProperty("available", player.isCreative()
                        || (player.experienceLevel >= costs[i] && lapisAvailable >= i + 1));
            }
            offers.add(offer);
        }
        data.add("offers", offers);
        data.addProperty("playerLevels", player.experienceLevel);
        data.addProperty("lapisAvailable", lapisAvailable);
        data.add("result", com.google.gson.JsonNull.INSTANCE);
        data.add("enchanted", new JsonArray());
        data.addProperty("taken", false);
        data.addProperty("openedByTool", openedByTool);
        if (option == null) {
            finish("offers", true, data, null);
            return true;
        }
        int index = option - 1;
        if (costs[index] <= 0) {
            finish("no_offer", false, data, "that enchantment option is not offered");
            return true;
        }
        if (!player.isCreative() && player.experienceLevel < costs[index]) {
            finish("insufficient_levels", false, data, "not enough XP levels for that option");
            return true;
        }
        if (!player.isCreative() && lapisAvailable < index + 1) {
            finish("no_lapis", false, data, "not enough lapis lazuli for that option");
            return true;
        }
        beforeEnchantSignature = enchantSignature(menu.getSlot(0).getItem());
        var gameMode = mc.gameMode;
        if (gameMode == null) {
            throw new SurvivalError("no_world", "no world is loaded");
        }
        gameMode.handleInventoryButtonClick(menu.containerId, index);
        waitTicks = 3;
        takeClicked = false;
        stage = Stage.TAKE;
        return false;
    }

    private boolean grindstoneResult() {
        ItemStack result = menu.getSlot(GrindstoneMenu.RESULT_SLOT).getItem();
        JsonObject data = baseData();
        data.add("result", resultJson(result));
        data.add("slots", roles());
        if (result.isEmpty()) {
            finish("no_result", false, data,
                    "the items cannot be repaired or have no enchantments to remove");
            return true;
        }
        if (take) {
            lastResult = result.copy();
            InventoryAdapter.click(ctx.mc(), menu, GrindstoneMenu.RESULT_SLOT, 0,
                    net.minecraft.world.inventory.ContainerInput.QUICK_MOVE);
            waitTicks = 2;
            stage = Stage.TAKE;
            return false;
        }
        data.addProperty("taken", false);
        data.addProperty("openedByTool", openedByTool);
        finish("done", true, data, null);
        return true;
    }

    private boolean takeStage() {
        Minecraft mc = ctx.mc();
        if (menuGone()) {
            finish("menu_closed", hint("the workstation screen closed while taking the result"));
            return true;
        }
        if (waitTicks-- > 0) {
            return false;
        }
        boolean enchanting = menu instanceof EnchantmentMenu;
        if (enchanting && !takeClicked) {
            takeClicked = true;
            lastResult = menu.getSlot(0).getItem().copy();
            lastEnchanted = enchanted(lastResult);
            if (option != null && enchantSignature(lastResult).equals(beforeEnchantSignature)) {
                JsonObject data = baseData();
                data.add("result", resultJson(lastResult));
                data.add("enchanted", lastEnchanted);
                data.addProperty("taken", false);
                finish("failed", false, data,
                        "the enchantment click was rejected; check levels, lapis and the item");
                return true;
            }
            if (take && !lastResult.isEmpty()) {
                InventoryAdapter.click(mc, menu, 0, 0,
                        net.minecraft.world.inventory.ContainerInput.QUICK_MOVE);
                waitTicks = 2;
                return false;
            }
        }
        JsonObject data = baseData();
        data.add("result", resultJson(lastResult));
        data.add("enchanted", lastEnchanted);
        data.addProperty("taken", take);
        data.addProperty("openedByTool", openedByTool);
        data.add("slots", roles());
        int resultSlot = menu instanceof AnvilMenu ? AnvilMenu.RESULT_SLOT
                : menu instanceof GrindstoneMenu ? GrindstoneMenu.RESULT_SLOT : -1;
        boolean resultStillThere = resultSlot >= 0 && !menu.getSlot(resultSlot).getItem().isEmpty();
        boolean ok = !lastResult.isEmpty() && !resultStillThere;
        finish(ok ? "done" : "partial", ok, data,
                ok ? null : resultStillThere
                        ? "the result slot is still occupied; free inventory space and retry"
                        : "no result item was produced");
        return true;
    }

    private boolean closeStage() {
        LocalPlayer player = requirePlayer(ctx.mc());
        if (player.containerMenu == player.inventoryMenu || closeWait-- <= 0) {
            sendPending();
            return true;
        }
        return false;
    }

    private void finish(String status, boolean ok, JsonObject data, String hint) {
        if (data == null) {
            data = baseData();
        }
        if (hint != null) {
            data.addProperty("hint", hint);
        }
        data.addProperty("openedByTool", openedByTool);
        boolean close = ok && take && openedByTool && !keepOpen
                && !"offers".equals(status) && !"no_result".equals(status);
        if (close) {
            this.pending = data;
            this.pendingStatus = status;
            ctx.menu().close(ctx.mc());
            closeWait = 60;
            stage = Stage.CLOSE;
            return;
        }
        sendResult(status, ok, data);
        stage = Stage.DONE;
    }

    private String pendingStatus;

    private void sendPending() {
        sendResult(pendingStatus, true, pending);
        stage = Stage.DONE;
    }

    private void finish(String status, JsonObject data) {
        finish(status, false, data, null);
    }

    private JsonObject baseData() {
        JsonObject data = new JsonObject();
        data.addProperty("station", station);
        data.addProperty("openedByTool", openedByTool);
        return data;
    }

    private JsonObject hint(String hint) {
        JsonObject data = baseData();
        if (hint != null) {
            data.addProperty("hint", hint);
        }
        return data;
    }

    private boolean expected(AbstractContainerMenu candidate) {
        return switch (station) {
            case "anvil" -> candidate instanceof AnvilMenu;
            case "enchanting_table" -> candidate instanceof EnchantmentMenu;
            case "grindstone" -> candidate instanceof GrindstoneMenu;
            default -> false;
        };
    }

    /** Queues moves for the missing amount; returns true when the item is not available at all. */
    private boolean queueMoveMissing(AbstractContainerMenu menu, int target, String item, int count) {
        ItemStack current = menu.getSlot(target).getItem();
        boolean targetEmpty = current.isEmpty();
        int needed = count;
        if (!targetEmpty) {
            if (!InventoryAdapter.matchesItem(current, item)) {
                throw new SurvivalError("slot_occupied",
                        "slot " + target + " already holds " + InventoryAdapter.itemId(current));
            }
            needed = count - current.getCount();
            if (needed <= 0) {
                return false;
            }
        }
        int source = -1;
        for (int i = 0; i < menu.slots.size(); i++) {
            Slot slot = menu.getSlot(i);
            if (slot.container instanceof net.minecraft.world.entity.player.Inventory
                    && InventoryAdapter.matchesItem(slot.getItem(), item)) {
                source = i;
                if (slot.getItem().getCount() >= needed) {
                    break;
                }
            }
        }
        if (source < 0) {
            return true;
        }
        int sourceCount = menu.getSlot(source).getItem().getCount();
        int move = Math.min(needed, sourceCount);
        clicks.add(SlotPlan.pickup(source));
        if (targetEmpty && move == sourceCount) {
            clicks.add(SlotPlan.pickup(target));
        } else {
            for (int i = 0; i < move; i++) {
                clicks.add(SlotPlan.placeOne(target));
            }
            if (move < sourceCount) {
                clicks.add(SlotPlan.pickup(source));
            }
        }
        return false;
    }

    private boolean menuGone() {
        LocalPlayer player = ctx.mc().player;
        return menu == null || player == null || player.containerMenu != menu;
    }

    private JsonObject roles() {
        JsonObject roles = new JsonObject();
        if (menu instanceof EnchantmentMenu) {
            roles.addProperty("item", 0);
            roles.addProperty("lapis", 1);
        } else if (menu instanceof AnvilMenu) {
            roles.addProperty("input", 0);
            roles.addProperty("additional", 1);
            roles.addProperty("result", 2);
        } else if (menu instanceof GrindstoneMenu) {
            roles.addProperty("input", 0);
            roles.addProperty("additional", 1);
            roles.addProperty("result", 2);
        }
        return roles;
    }

    private JsonElement resultJson(ItemStack stack) {
        return InventoryAdapter.itemJson(stack);
    }

    private JsonArray enchanted(ItemStack stack) {
        JsonArray array = new JsonArray();
        ItemEnchantments enchantments = stack.getEnchantments();
        for (var entry : enchantments.entrySet()) {
            JsonObject json = new JsonObject();
            String id = entry.getKey().unwrapKey()
                    .map(key -> key.identifier().toString())
                    .orElse("unknown");
            json.addProperty("id", id);
            json.addProperty("level", entry.getIntValue());
            array.add(json);
        }
        return array;
    }

    private static String enchantSignature(ItemStack stack) {
        List<String> entries = new java.util.ArrayList<>();
        for (var entry : stack.getEnchantments().entrySet()) {
            String id = entry.getKey().unwrapKey()
                    .map(key -> key.identifier().toString())
                    .orElse("unknown");
            entries.add(id + "=" + entry.getIntValue());
        }
        entries.sort(String::compareTo);
        return String.join(",", entries);
    }

    private String clue(EnchantmentMenu menu, int index) {
        int clue = menu.enchantClue[index];
        if (clue < 0) {
            return null;
        }
        var level = ctx.mc().level;
        if (level == null) {
            return null;
        }
        var registry = level.registryAccess().lookupOrThrow(Registries.ENCHANTMENT);
        return registry.get(clue)
                .map(reference -> reference.key().identifier().toString())
                .orElse(null);
    }

    private static int countItem(LocalPlayer player) {
        int count = 0;
        for (Slot slot : player.inventoryMenu.slots) {
            if (InventoryAdapter.matchesItem(slot.getItem(), "minecraft:lapis_lazuli")) {
                count += slot.getItem().getCount();
            }
        }
        return count;
    }

    private static LocalPlayer requirePlayer(Minecraft mc) {
        LocalPlayer player = mc.player;
        if (player == null) {
            throw new SurvivalError("no_world", "no world is loaded");
        }
        return player;
    }
}
