package crkcel.mcpForMinecraft.client.survival.container;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.survival.InventoryAdapter;
import crkcel.mcpForMinecraft.client.survival.JsonArgs;
import crkcel.mcpForMinecraft.client.survival.SurvivalError;
import crkcel.mcpForMinecraft.client.survival.menu.MenuKind;
import crkcel.mcpForMinecraft.client.survival.menu.MenuReport;
import crkcel.mcpForMinecraft.client.survival.menu.SlotPlan;
import crkcel.mcpForMinecraft.client.survival.task.Task;
import crkcel.mcpForMinecraft.client.survival.task.TaskContext;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.world.entity.player.Inventory;
import net.minecraft.world.inventory.AbstractContainerMenu;
import net.minecraft.world.inventory.Slot;
import net.minecraft.world.item.ItemStack;
import org.java_websocket.WebSocket;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Moves item stacks between the open container and the player inventory with
 * one click per tick. The plan comes from {@link TransferPlanner}; this task
 * re-validates the menu every tick and turns allocations into vanilla pickup /
 * right-click sequences.
 */
@SuppressWarnings("resource")
public final class TransferTask extends Task {
    public static final int DEFAULT_TICKS = 200;
    private static final int SETTLE_TICKS = 2;

    private final int menuId;
    private final String item;
    private final Integer originalCount;
    private final TransferPlanner.Direction direction;
    private final Deque<SlotPlan> clicks = new ArrayDeque<>();
    private final TransferPlanner.Plan plan;
    private int settle = SETTLE_TICKS;
    private boolean executed;
    private String immediateStatus;
    private boolean immediateOk;
    private JsonObject immediateData;

    public TransferTask(TaskContext ctx, WebSocket connection, String requestId, JsonObject message) {
        super(ctx, connection, requestId, "containerTransfer",
                ctx.ticks() + JsonArgs.bounded(message, "timeoutTicks", DEFAULT_TICKS, 600));
        AbstractContainerMenu menu = requireOpenMenu(ctx);
        this.menuId = menu.containerId;
        this.item = message.has("item") && !message.get("item").isJsonNull()
                ? InventoryAdapter.normalizeId(message.get("item").getAsString())
                : null;
        Integer requestedCount = null;
        if (message.has("count") && message.get("count").isJsonPrimitive()) {
            requestedCount = message.get("count").getAsInt();
            if (requestedCount < 1 || requestedCount > 2304) {
                throw new IllegalArgumentException("count must be 1-2304");
            }
        }
        this.originalCount = requestedCount;

        List<Integer> fromSlots = intList(message, "fromSlots");
        List<Integer> toSlots = intList(message, "toSlots");
        String directionName = JsonArgs.string(message, "direction");
        if (fromSlots != null && directionName != null) {
            throw new SurvivalError("invalid_args", "pass either 'direction' or 'fromSlots', not both");
        }
        if (fromSlots != null) {
            this.direction = TransferPlanner.Direction.EXPLICIT;
        } else if ("withdraw".equals(directionName)) {
            this.direction = TransferPlanner.Direction.WITHDRAW;
        } else if (directionName == null || "deposit".equals(directionName)) {
            this.direction = TransferPlanner.Direction.DEPOSIT;
        } else {
            throw new SurvivalError("invalid_args", "direction must be deposit or withdraw");
        }
        validateSlots(menu, fromSlots);
        validateSlots(menu, toSlots);

        List<TransferPlanner.SlotView> views = new ArrayList<>();
        MenuKind kind = MenuKind.of(menu);
        for (int i = 0; i < menu.slots.size(); i++) {
            Slot slot = menu.getSlot(i);
            ItemStack stack = slot.getItem();
            views.add(new TransferPlanner.SlotView(i, InventoryAdapter.itemId(stack), stack.getCount(),
                    slot.getMaxStackSize(stack), slot.container instanceof Inventory,
                    MenuReport.isResultSlot(kind, i)));
        }
        int maxClicks = JsonArgs.bounded(message, "timeoutTicks", DEFAULT_TICKS, 600) - 20;
        this.plan = TransferPlanner.plan(views, direction, fromSlots, toSlots, item, requestedCount,
                maxClicks, (source, target) -> ItemStack.isSameItemSameComponents(
                        menu.getSlot(source.slot()).getItem(), menu.getSlot(target.slot()).getItem()));

        if (JsonArgs.flag(message, "dryRun", false)) {
            JsonObject data = baseData();
            data.addProperty("status", "dry_run");
            data.addProperty("ok", true);
            data.add("plan", TransferPlanner.describe(plan));
            data.add("moved", describeMoves());
            data.add("skipped", skippedJson());
            this.immediateStatus = "dry_run";
            this.immediateOk = true;
            this.immediateData = data;
        } else if (plan.noItems()) {
            JsonObject data = baseData();
            data.addProperty("status", "no_items");
            data.addProperty("ok", false);
            data.add("skipped", skippedJson());
            this.immediateStatus = "no_items";
            this.immediateOk = false;
            this.immediateData = data;
        } else {
            buildClicks(menu);
        }
    }

    private static AbstractContainerMenu requireOpenMenu(TaskContext ctx) {
        Minecraft mc = ctx.mc();
        LocalPlayer player = mc.player;
        if (player == null) {
            throw new SurvivalError("no_world", "no world is loaded");
        }
        AbstractContainerMenu menu = player.containerMenu;
        if (menu == player.inventoryMenu) {
            throw new SurvivalError("no_menu", "open a container first (manage_container action 'open')");
        }
        if (!menu.getCarried().isEmpty()) {
            throw new SurvivalError("cursor_not_empty", "the cursor already holds an item; place it first");
        }
        return menu;
    }

    @Override
    public String describe() {
        return "transferring " + (item == null ? "items" : item) + " (" + direction.name().toLowerCase() + ")";
    }

    @Override
    public boolean tick() {
        if (executed) {
            return true;
        }
        if (immediateStatus != null) {
            sendResult(immediateStatus, immediateOk, immediateData);
            executed = true;
            return true;
        }
        Minecraft mc = ctx.mc();
        LocalPlayer player = mc.player;
        if (player == null) {
            sendResult("menu_closed", false, null);
            return true;
        }
        AbstractContainerMenu menu = player.containerMenu;
        if (menu == player.inventoryMenu || menu.containerId != menuId) {
            JsonObject data = baseData();
            data.addProperty("hint", "the container closed during the transfer");
            sendResult("menu_closed", false, data);
            return true;
        }
        if (!clicks.isEmpty()) {
            SlotPlan step = clicks.poll();
            if (step.slot() >= 0 && step.slot() < menu.slots.size()) {
                InventoryAdapter.click(mc, menu, step.slot(), step.button(), step.input());
            }
            return false;
        }
        if (settle-- > 0) {
            return false;
        }
        boolean partial = plan.noSpace() || plan.capped() || plan.planned() < plan.requested();
        String status = partial ? "partial" : "done";
        JsonObject data = baseData();
        data.addProperty("status", status);
        data.addProperty("ok", !partial);
        data.add("moved", describeMoves());
        data.add("skipped", skippedJson());
        boolean cursorEmpty = menu.getCarried().isEmpty();
        data.addProperty("cursorEmpty", cursorEmpty);
        if (!cursorEmpty) {
            data.addProperty("hint", "the cursor still holds items; place them manually before closing the screen");
        } else if (partial) {
            data.addProperty("hint", plan.noSpace()
                    ? "not enough target space; free some slots and retry"
                    : "stopped early to stay within the click budget; retry for the rest");
        }
        sendResult(status, !partial, data);
        executed = true;
        return true;
    }

    private JsonObject baseData() {
        int requested = originalCount != null ? originalCount : plan.requested();
        JsonObject data = new JsonObject();
        data.addProperty("requested", requested);
        data.addProperty("movedCount", plan.planned());
        data.addProperty("remaining", Math.max(0, requested - plan.planned()));
        return data;
    }

    private void buildClicks(AbstractContainerMenu menu) {
        for (TransferPlanner.Move move : plan.moves()) {
            clicks.add(SlotPlan.pickup(move.sourceSlot()));
            boolean wholeStack = move.amount() == menu.getSlot(move.sourceSlot()).getItem().getCount();
            boolean singleTarget = move.allocations().size() == 1
                    && move.allocations().getFirst().amount() == move.amount();
            for (TransferPlanner.Allocation allocation : move.allocations()) {
                if (wholeStack && singleTarget) {
                    clicks.add(SlotPlan.pickup(allocation.slot()));
                } else {
                    for (int i = 0; i < allocation.amount(); i++) {
                        clicks.add(SlotPlan.placeOne(allocation.slot()));
                    }
                }
            }
            if (!wholeStack) {
                clicks.add(SlotPlan.pickup(move.sourceSlot()));
            }
        }
    }

    private JsonArray describeMoves() {
        Map<String, JsonObject> byItem = new LinkedHashMap<>();
        for (TransferPlanner.Move move : plan.moves()) {
            JsonObject entry = byItem.computeIfAbsent(move.item(), key -> {
                JsonObject json = new JsonObject();
                json.addProperty("item", key);
                json.addProperty("count", 0);
                json.add("from", new JsonArray());
                json.add("to", new JsonArray());
                return json;
            });
            entry.addProperty("count", entry.get("count").getAsInt() + move.amount());
            entry.getAsJsonArray("from").add(move.sourceSlot());
            for (TransferPlanner.Allocation allocation : move.allocations()) {
                entry.getAsJsonArray("to").add(allocation.slot());
            }
        }
        JsonArray array = new JsonArray();
        for (JsonObject entry : byItem.values()) {
            array.add(entry);
        }
        return array;
    }

    private JsonArray skippedJson() {
        JsonArray array = new JsonArray();
        for (TransferPlanner.Skip skip : plan.skipped()) {
            JsonObject entry = new JsonObject();
            entry.addProperty("slot", skip.slot());
            entry.addProperty("reason", skip.reason());
            array.add(entry);
        }
        return array;
    }

    private static List<Integer> intList(JsonObject message, String key) {
        if (!message.has(key) || message.get(key).isJsonNull()) {
            return null;
        }
        if (!message.get(key).isJsonArray()) {
            throw new SurvivalError("invalid_args", "'" + key + "' must be an array of slot indices");
        }
        JsonArray array = message.getAsJsonArray(key);
        List<Integer> slots = new ArrayList<>();
        for (var element : array) {
            if (!element.isJsonPrimitive() || !element.getAsJsonPrimitive().isNumber()) {
                throw new SurvivalError("invalid_args", "'" + key + "' must contain slot indices");
            }
            slots.add(element.getAsInt());
        }
        return slots;
    }

    private static void validateSlots(AbstractContainerMenu menu, List<Integer> slots) {
        if (slots == null) {
            return;
        }
        for (int slot : slots) {
            if (slot < 0 || slot >= menu.slots.size()) {
                throw new SurvivalError("invalid_args",
                        "slot " + slot + " is outside the open menu (0-" + (menu.slots.size() - 1) + ")");
            }
        }
    }
}
