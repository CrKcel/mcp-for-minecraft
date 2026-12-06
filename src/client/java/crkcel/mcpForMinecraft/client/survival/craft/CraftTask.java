package crkcel.mcpForMinecraft.client.survival.craft;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.survival.InventoryAdapter;
import crkcel.mcpForMinecraft.client.survival.JsonArgs;
import crkcel.mcpForMinecraft.client.survival.SurvivalActions;
import crkcel.mcpForMinecraft.client.survival.SurvivalError;
import crkcel.mcpForMinecraft.client.survival.menu.MenuSession;
import crkcel.mcpForMinecraft.client.survival.task.Task;
import crkcel.mcpForMinecraft.client.survival.task.TaskContext;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.world.inventory.AbstractContainerMenu;
import net.minecraft.world.inventory.AbstractCraftingMenu;
import net.minecraft.world.inventory.ContainerInput;
import net.minecraft.world.inventory.CraftingMenu;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.block.Blocks;
import org.java_websocket.WebSocket;

import java.util.ArrayDeque;
import java.util.Deque;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Executes one recipe through the vanilla recipe book: place the recipe into the
 * 2×2 grid or a nearby crafting table, quick-move the result until the target
 * count is reached, then return leftover grid items and restore the menu state.
 */
@SuppressWarnings("resource")
public final class CraftTask extends Task {
    public static final int DEFAULT_TICKS = 400;
    private static final int TABLE_RADIUS = 4;

    private enum Stage {
        PREFLIGHT,
        ENSURE_MENU,
        PLACE,
        COLLECT,
        CLEANUP,
        CLOSE,
        DONE
    }

    private final RecipeCatalog.ResolvedRecipe recipe;
    private final int requested;
    private final BlockPos tablePos;
    private final boolean dryRun;
    private final boolean keepOpen;
    private final int outputPerBatch;
    private final JsonArray alternatives;
    private final Map<String, Integer> beforeCounts;
    private final Set<String> materialIds;
    private final JsonArray initialMissing;

    private Stage stage = Stage.PREFLIGHT;
    private final boolean needsTable;
    private boolean openedStation;
    private boolean usingInventory;
    private int crafted;
    private int waitTicks;
    private int closeWait;
    private boolean closeRequested;
    private String hint;
    private AbstractContainerMenu activeMenu;
    private int resultSlot;
    private List<Integer> gridSlots = List.of();
    private final Deque<Integer> cleanupQueue = new ArrayDeque<>();
    private final JsonArray leftovers = new JsonArray();

    public CraftTask(TaskContext ctx, WebSocket connection, String requestId, JsonObject message) {
        super(ctx, connection, requestId, "craft",
                ctx.ticks() + JsonArgs.bounded(message, "timeoutTicks", DEFAULT_TICKS, 1200));
        this.requested = Math.clamp(JsonArgs.intOr(message, "count", 1), 1, 1024);
        String stationMode = message.has("station") && !message.get("station").isJsonNull()
                ? message.get("station").getAsString()
                : "auto";
        if (!Set.of("auto", "inventory", "table").contains(stationMode)) {
            throw new IllegalArgumentException("station must be auto, inventory or table");
        }
        this.tablePos = parsePos(message);
        this.dryRun = JsonArgs.flag(message, "dryRun", false);
        this.keepOpen = JsonArgs.flag(message, "keepOpen", false);
        this.recipe = RecipeCatalog.resolve(ctx.mc(), message);
        this.outputPerBatch = recipe.output().getCount();
        this.needsTable = recipe.needsTable() || "table".equals(stationMode);
        if ("inventory".equals(stationMode) && recipe.needsTable()) {
            throw new SurvivalError("no_station", "this recipe needs a 3x3 crafting table");
        }
        this.beforeCounts = RecipeCatalog.inventoryCounts(ctx.mc());
        this.materialIds = new LinkedHashSet<>();
        for (RecipeCatalog.Requirement requirement : recipe.requirements()) {
            for (RecipeCatalog.IngredientOption option : requirement.options()) {
                materialIds.add(option.item());
            }
        }
        this.initialMissing = RecipeCatalog.missing(ctx.mc(), recipe);
        this.alternatives = recipe.candidate().recipeId() == null && message.has("item") && !message.get("item").isJsonNull()
                ? RecipeCatalog.alternatives(ctx.mc(), message.get("item").getAsString(), recipe.displayId().index())
                : new JsonArray();
    }

    /** Optional tablePos [x,y,z]; kept separate from the blockPos "pos" helper. */
    private static BlockPos parsePos(JsonObject message) {
        if (!message.has("tablePos") || !message.get("tablePos").isJsonArray()) {
            return null;
        }
        JsonArray pos = message.getAsJsonArray("tablePos");
        if (pos.size() != 3) {
            throw new IllegalArgumentException("'tablePos' must have exactly 3 entries");
        }
        return new BlockPos(pos.get(0).getAsInt(), pos.get(1).getAsInt(), pos.get(2).getAsInt());
    }

    @Override
    public String describe() {
        return "crafting " + InventoryAdapter.itemId(recipe.output()) + " x" + requested;
    }

    @Override
    public boolean tick() {
        return switch (stage) {
            case PREFLIGHT -> preflight();
            case ENSURE_MENU -> ensureMenu();
            case PLACE -> place();
            case COLLECT -> collect();
            case CLEANUP -> cleanup();
            case CLOSE -> closeStage();
            case DONE -> true;
        };
    }

    private boolean preflight() {
        if (dryRun) {
            int batches = CraftPlanner.batches(requested, outputPerBatch);
            JsonObject data = baseData();
            data.addProperty("status", "dry_run");
            data.addProperty("ok", true);
            data.addProperty("batches", batches);
            data.addProperty("estimatedOutput", CraftPlanner.produced(batches, outputPerBatch));
            sendResult("dry_run", true, data);
            return true;
        }
        if (!recipe.craftable()) {
            JsonObject data = baseData();
            data.addProperty("status", "missing_materials");
            data.addProperty("ok", false);
            data.add("missing", initialMissing);
            data.addProperty("hint", "obtain the missing ingredients first; nothing was clicked");
            sendResult("missing_materials", false, data);
            return true;
        }
        stage = Stage.ENSURE_MENU;
        return false;
    }

    private boolean ensureMenu() {
        Minecraft mc = ctx.mc();
        LocalPlayer player = mc.player;
        if (player == null) {
            sendResult("no_world", false, null);
            return true;
        }
        MenuSession session = ctx.menu();
        if (session.isOpen()) {
            AbstractContainerMenu menu = session.current(mc);
            if (menu instanceof CraftingMenu) {
                openedStation = session.openedByTool();
                return menuReady(menu);
            }
            if (needsTable) {
                JsonObject data = baseData();
                data.addProperty("hint", "another container screen is open; close it first");
                sendResult("menu_open", false, data);
                return true;
            }
            session.close(mc);
            waitTicks = 2;
            return false;
        }
        if (session.isOpening()) {
            return false;
        }
        if (session.isClosing()) {
            return false;
        }
        if (session.failureCode() != null) {
            String code = session.failureCode();
            String failureHint = session.failureHint();
            session.reset();
            JsonObject data = baseData();
            data.addProperty("hint", failureHint);
            sendResult(code, false, data);
            return true;
        }
        if (player.containerMenu != player.inventoryMenu) {
            JsonObject data = baseData();
            data.addProperty("hint", "another container screen is open; close it first");
            sendResult("menu_open", false, data);
            return true;
        }
        if (!needsTable) {
            usingInventory = true;
            return menuReady(player.inventoryMenu);
        }
        BlockPos table = tablePos != null ? tablePos : findTable(mc);
        if (table == null) {
            JsonObject data = baseData();
            data.addProperty("hint", "no crafting table within " + TABLE_RADIUS + " blocks; place one or pass tablePos");
            sendResult("no_station", false, data);
            return true;
        }
        session.beginBlock(mc, table, SurvivalActions.faceTowardPlayer(mc, table), ctx.ticks(), 80);
        openedStation = true;
        return false;
    }

    private boolean menuReady(AbstractContainerMenu menu) {
        this.activeMenu = menu;
        if (!(menu instanceof AbstractCraftingMenu crafting)) {
            JsonObject data = baseData();
            data.addProperty("hint", "the open menu is not a crafting menu");
            sendResult("wrong_menu", false, data);
            return true;
        }
        this.resultSlot = menu.slots.indexOf(crafting.getResultSlot());
        this.gridSlots = crafting.getInputGridSlots().stream()
                .map(menu.slots::indexOf)
                .filter(index -> index >= 0)
                .toList();
        if (gridSlots.isEmpty() || resultSlot < 0) {
            JsonObject data = baseData();
            data.addProperty("hint", "the crafting grid is unavailable in this menu");
            sendResult("failed", false, data);
            return true;
        }
        stage = Stage.PLACE;
        return false;
    }

    private boolean place() {
        Minecraft mc = ctx.mc();
        if (menuUnusable()) {
            JsonObject data = baseData();
            data.addProperty("hint", "the crafting screen closed before the recipe could be placed");
            sendResult("menu_closed", false, data);
            return true;
        }
        var gameMode = mc.gameMode;
        if (gameMode == null) {
            sendResult("no_world", false, null);
            return true;
        }
        gameMode.handlePlaceRecipe(activeMenu.containerId, recipe.displayId(), true);
        waitTicks = 1;
        stage = Stage.COLLECT;
        return false;
    }

    private boolean collect() {
        Minecraft mc = ctx.mc();
        if (menuUnusable()) {
            JsonObject data = baseData();
            data.addProperty("hint", "the crafting screen closed during crafting; leftover items stay in the grid");
            sendResult("menu_closed", false, data);
            return true;
        }
        if (waitTicks > 0) {
            waitTicks--;
            return false;
        }
        ItemStack result = activeMenu.getSlot(resultSlot).getItem();
        if (!result.isEmpty()) {
            if (!InventoryAdapter.matchesItem(result, InventoryAdapter.itemId(recipe.output()))) {
                JsonObject data = baseData();
                data.addProperty("hint", "the result slot holds an unexpected item; stop and inspect the menu");
                sendResult("failed", false, data);
                return true;
            }
            crafted += result.getCount();
            InventoryAdapter.click(mc, activeMenu, resultSlot, 0, ContainerInput.QUICK_MOVE);
            waitTicks = 1;
            return false;
        }
        if (crafted >= requested) {
            beginCleanup();
            return false;
        }
        if (expired()) {
            hint = "timed out while crafting";
            beginCleanup();
            return false;
        }
        if (gridHasItems()) {
            stage = Stage.PLACE;
            return false;
        }
        hint = "ingredients ran out before reaching the requested count";
        beginCleanup();
        return false;
    }

    private void beginCleanup() {
        cleanupQueue.clear();
        for (int slot : gridSlots) {
            if (!activeMenu.getSlot(slot).getItem().isEmpty()) {
                cleanupQueue.add(slot);
            }
        }
        stage = Stage.CLEANUP;
    }

    private boolean cleanup() {
        Minecraft mc = ctx.mc();
        if (menuUnusable()) {
            finishWithStatus("menu_closed");
            return true;
        }
        if (!cleanupQueue.isEmpty()) {
            int slot = cleanupQueue.poll();
            ItemStack stack = activeMenu.getSlot(slot).getItem();
            if (!stack.isEmpty()) {
                JsonObject leftover = new JsonObject();
                leftover.addProperty("slot", slot);
                leftover.addProperty("item", InventoryAdapter.itemId(stack));
                leftover.addProperty("count", stack.getCount());
                leftovers.add(leftover);
                InventoryAdapter.click(mc, activeMenu, slot, 0, ContainerInput.QUICK_MOVE);
            }
            waitTicks = 1;
            return false;
        }
        if (waitTicks > 0) {
            waitTicks--;
            return false;
        }
        if (openedStation && !keepOpen && !closeRequested) {
            closeRequested = true;
            ctx.menu().close(mc);
            closeWait = 60;
            stage = Stage.CLOSE;
            return false;
        }
        finishWithStatus(crafted >= requested ? "done" : "partial");
        return true;
    }

    private boolean closeStage() {
        LocalPlayer player = ctx.mc().player;
        if (player == null || player.containerMenu == player.inventoryMenu || closeWait-- <= 0) {
            finishWithStatus(crafted >= requested ? "done" : "partial");
            return true;
        }
        return false;
    }

    private void finishWithStatus(String status) {
        JsonObject data = baseData();
        data.addProperty("status", status);
        data.addProperty("ok", "done".equals(status));
        data.addProperty("crafted", crafted);
        data.addProperty("batches", CraftPlanner.batches(crafted, outputPerBatch));
        data.add("consumed", consumed());
        data.add("missing", initialMissing);
        data.addProperty("stationUsed", needsTable || !usingInventory ? "table" : "inventory");
        data.addProperty("openedStation", openedStation);
        data.addProperty("closedStation", closeRequested);
        data.add("leftovers", leftovers);
        data.add("alternatives", alternatives);
        if (hint != null) {
            data.addProperty("hint", hint);
        } else {
            data.add("hint", com.google.gson.JsonNull.INSTANCE);
        }
        sendResult(status, "done".equals(status), data);
        stage = Stage.DONE;
    }

    private JsonObject baseData() {
        JsonObject data = new JsonObject();
        data.add("recipe", RecipeCatalog.recipeSummary(recipe));
        data.addProperty("requested", requested);
        data.addProperty("outputPerBatch", outputPerBatch);
        return data;
    }

    private JsonArray consumed() {
        Map<String, Integer> after = RecipeCatalog.inventoryCounts(ctx.mc());
        String outputId = InventoryAdapter.itemId(recipe.output());
        JsonArray consumed = new JsonArray();
        for (String id : materialIds) {
            if (id.equals(outputId)) {
                continue;
            }
            int used = Math.max(0, beforeCounts.getOrDefault(id, 0) - after.getOrDefault(id, 0));
            if (used > 0) {
                JsonObject entry = new JsonObject();
                entry.addProperty("item", id);
                entry.addProperty("count", used);
                consumed.add(entry);
            }
        }
        return consumed;
    }

    private boolean gridHasItems() {
        for (int slot : gridSlots) {
            if (!activeMenu.getSlot(slot).getItem().isEmpty()) {
                return true;
            }
        }
        return false;
    }

    private boolean menuUnusable() {
        LocalPlayer player = ctx.mc().player;
        return activeMenu == null || player == null || player.containerMenu != activeMenu;
    }

    private BlockPos findTable(Minecraft mc) {
        LocalPlayer player = mc.player;
        var level = mc.level;
        if (player == null || level == null) {
            throw new SurvivalError("no_world", "no world is loaded");
        }
        BlockPos center = player.blockPosition();
        BlockPos best = null;
        double bestDistance = Double.POSITIVE_INFINITY;
        for (int dx = -TABLE_RADIUS; dx <= TABLE_RADIUS; dx++) {
            for (int dy = -3; dy <= 3; dy++) {
                for (int dz = -TABLE_RADIUS; dz <= TABLE_RADIUS; dz++) {
                    BlockPos pos = center.offset(dx, dy, dz);
                    if (!level.getBlockState(pos).is(Blocks.CRAFTING_TABLE)) {
                        continue;
                    }
                    if (!player.isWithinBlockInteractionRange(pos, 0.0)) {
                        continue;
                    }
                    double distance = player.distanceToSqr(
                            pos.getX() + 0.5, pos.getY() + 0.5, pos.getZ() + 0.5);
                    if (distance < bestDistance) {
                        bestDistance = distance;
                        best = pos;
                    }
                }
            }
        }
        return best;
    }
}
