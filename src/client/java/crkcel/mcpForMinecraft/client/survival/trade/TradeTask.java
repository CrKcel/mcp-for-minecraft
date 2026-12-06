package crkcel.mcpForMinecraft.client.survival.trade;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.survival.InventoryAdapter;
import crkcel.mcpForMinecraft.client.survival.JsonArgs;
import crkcel.mcpForMinecraft.client.survival.SurvivalError;
import crkcel.mcpForMinecraft.client.survival.menu.MenuSession;
import crkcel.mcpForMinecraft.client.survival.task.Task;
import crkcel.mcpForMinecraft.client.survival.task.TaskContext;
import net.minecraft.client.Minecraft;
import net.minecraft.network.protocol.game.ServerboundSelectTradePacket;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.npc.villager.Villager;
import net.minecraft.world.inventory.ContainerInput;
import net.minecraft.world.inventory.MerchantMenu;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.trading.Merchant;
import net.minecraft.world.item.trading.MerchantOffer;
import net.minecraft.world.item.trading.MerchantOffers;
import org.java_websocket.WebSocket;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Villager / wandering-trader flow: opens the merchant menu, reports every
 * offer (including pages beyond the screen) and executes selected trades one
 * server-confirmed step per tick.
 */
@SuppressWarnings("resource")
public final class TradeTask extends Task {
    public static final int DEFAULT_TICKS = 400;

    private enum Stage {
        ENSURE_MENU,
        READ,
        TRADE_SELECT,
        TRADE_RESULT,
        TRADE_SETTLE,
        CLOSE,
        DONE
    }

    private final Entity merchantEntity;
    private final String action;
    private final int index;
    private final int requestedTrades;
    private final boolean dryRun;
    private final boolean keepOpen;

    private Stage stage = Stage.ENSURE_MENU;
    private MerchantMenu menu;
    private int settleTicks = 2;
    private int waitTicks;
    private int closeWait;
    private int tradesDone;
    private int plannedTrades;
    private boolean partial;
    private String pendingStatus;
    private JsonObject pending;
    private boolean pendingOk;
    private boolean openedByTool;
    private String fingerprint;
    private final Map<String, Integer> consumed = new LinkedHashMap<>();
    private final Map<String, Integer> received = new LinkedHashMap<>();

    public TradeTask(TaskContext ctx, WebSocket connection, String requestId, JsonObject message) {
        super(ctx, connection, requestId, "villager",
                ctx.ticks() + JsonArgs.bounded(message, "timeoutTicks", DEFAULT_TICKS, 600));
        this.merchantEntity = ctx.resolveEntity(message);
        if (!(merchantEntity instanceof Merchant)) {
            throw new SurvivalError("no_merchant",
                    merchantEntity.getName().getString() + " has no trading interface");
        }
        var player = requirePlayer(ctx.mc());
        if (player.distanceTo(merchantEntity) > player.entityInteractionRange()) {
            throw new SurvivalError("target_too_far",
                    "the merchant is " + Math.round(player.distanceTo(merchantEntity))
                            + " blocks away; use walk_to to approach first");
        }
        this.action = message.has("action") && !message.get("action").isJsonNull()
                ? message.get("action").getAsString()
                : "offers";
        if (!"offers".equals(action) && !"trade".equals(action)) {
            throw new SurvivalError("invalid_args", "action must be offers or trade");
        }
        this.index = JsonArgs.intOr(message, "index", 0);
        if (index < 0 || index > 63) {
            throw new SurvivalError("invalid_args", "index must be 0-63");
        }
        this.requestedTrades = Math.clamp(JsonArgs.intOr(message, "count", 1), 1, 64);
        this.dryRun = JsonArgs.flag(message, "dryRun", false);
        this.keepOpen = JsonArgs.flag(message, "keepOpen", false);
    }

    @Override
    public String describe() {
        return "trading with " + merchantEntity.getName().getString();
    }

    @Override
    public boolean tick() {
        return switch (stage) {
            case ENSURE_MENU -> ensureMenu();
            case READ -> read();
            case TRADE_SELECT -> selectTrade();
            case TRADE_RESULT -> tradeResult();
            case TRADE_SETTLE -> tradeSettle();
            case CLOSE -> closeStage();
            case DONE -> true;
        };
    }

    private boolean ensureMenu() {
        Minecraft mc = ctx.mc();
        var player = requirePlayer(mc);
        MenuSession session = ctx.menu();
        if (session.isOpen()) {
            var current = session.current(mc);
            if (current instanceof MerchantMenu merchantMenu) {
                this.menu = merchantMenu;
                this.openedByTool = session.openedByTool();
                stage = Stage.READ;
                return false;
            }
            finish("wrong_menu", hint("the open screen is not a merchant menu"));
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
            if (player.containerMenu instanceof MerchantMenu merchantMenu) {
                session.adopt(mc);
                this.menu = merchantMenu;
                this.openedByTool = false;
                stage = Stage.READ;
                return false;
            }
            finish("no_merchant", hint("another container screen is open; close it first"));
            return true;
        }
        if (merchantEntity.isRemoved()) {
            finish("no_merchant", hint("the merchant entity is gone"));
            return true;
        }
        session.beginEntity(mc, merchantEntity, ctx.ticks(), 100);
        return false;
    }

    private boolean read() {
        if (menuGone()) {
            finish("no_merchant", hint("the merchant screen closed before its offers were read"));
            return true;
        }
        if (settleTicks-- > 0) {
            return false;
        }
        MerchantOffers offers = menu.getOffers();
        if (offers.isEmpty()) {
            finish("no_merchant", hint("the merchant has no offers"));
            return true;
        }
        if ("offers".equals(action)) {
            JsonObject data = baseData();
            data.addProperty("status", "offers");
            data.addProperty("ok", true);
            data.add("merchant", merchantJson());
            data.add("offers", offersJson(offers));
            data.addProperty("openedByTool", openedByTool);
            sendResult("offers", true, data);
            stage = Stage.DONE;
            return true;
        }
        if (index >= offers.size()) {
            finish("offer_changed", hint("offer index " + index + " no longer exists; "
                    + "read the offers again"));
            return true;
        }
        MerchantOffer offer = offers.get(index);
        fingerprint = fingerprint(offer);
        int available = TradeMath.availableTrades(offer.getUses(), offer.getMaxUses(), requestedTrades);
        if (available <= 0) {
            JsonObject data = baseData();
            data.addProperty("status", "out_of_stock");
            data.addProperty("ok", false);
            data.add("offer", offerJson(index, offer));
            finishWith("out_of_stock", false, data, "the offer is sold out; villagers restock over time");
            return true;
        }
        this.plannedTrades = available;
        this.partial = available < requestedTrades;
        List<TradeMath.Cost> perTrade = costs(offer);
        List<TradeMath.Cost> missing = TradeMath.missing(perTrade, available, inventory());
        if (!missing.isEmpty()) {
            JsonObject data = baseData();
            data.addProperty("status", "missing_payment");
            data.addProperty("ok", false);
            data.add("offer", offerJson(index, offer));
            data.add("missing", costsJson(missing));
            finishWith("missing_payment", false, data, "not enough payment items for the requested trades");
            return true;
        }
        if (dryRun) {
            JsonObject data = baseData();
            data.addProperty("status", "dry_run");
            data.addProperty("ok", true);
            data.addProperty("availableTrades", available);
            data.addProperty("requestedTrades", requestedTrades);
            data.add("offer", offerJson(index, offer));
            finishWith("dry_run", true, data, null);
            return true;
        }
        settleTicks = 2;
        stage = Stage.TRADE_SELECT;
        return false;
    }

    private boolean selectTrade() {
        if (menuGone()) {
            finish("menu_closed", hint("the merchant screen closed during the trade"));
            return true;
        }
        MerchantOffers offers = menu.getOffers();
        if (index >= offers.size()) {
            finish("offer_changed", hint("the offer list changed; read the offers again"));
            return true;
        }
        MerchantOffer offer = offers.get(index);
        if (offer.isOutOfStock() || offer.getUses() >= offer.getMaxUses()) {
            finishTrade("out_of_stock", "the offer sold out during the trade");
            return true;
        }
        if (!fingerprint.equals(fingerprint(offer))) {
            finishTrade("offer_changed", "the offer changed during the trade");
            return true;
        }
        List<TradeMath.Cost> perTrade = costs(offer);
        List<TradeMath.Cost> missing = TradeMath.missing(perTrade, 1, inventory());
        if (!missing.isEmpty()) {
            finishTrade("missing_payment", "ran out of payment items after " + tradesDone + " trades");
            return true;
        }
        menu.setSelectionHint(index);
        menu.tryMoveItems(index);
        requirePlayer(ctx.mc()).connection.send(new ServerboundSelectTradePacket(index));
        waitTicks = 1;
        stage = Stage.TRADE_RESULT;
        return false;
    }

    private boolean tradeResult() {
        if (waitTicks-- > 0) {
            return false;
        }
        if (menuGone()) {
            finish("menu_closed", hint("the merchant screen closed during the trade"));
            return true;
        }
        ItemStack result = menu.getSlot(2).getItem();
        if (result.isEmpty()) {
            if (settleTicks-- > 0) {
                return false;
            }
            finishTrade("failed", "the server did not produce a trade result (server_rejected); "
                    + "the offer may have changed or the payment was rejected");
            return true;
        }
        MerchantOffers offers = menu.getOffers();
        if (index < offers.size()) {
            MerchantOffer offer = offers.get(index);
            for (TradeMath.Cost cost : costs(offer)) {
                consumed.merge(cost.item(), cost.count(), Integer::sum);
            }
        }
        received.merge(InventoryAdapter.itemId(result), result.getCount(), Integer::sum);
        InventoryAdapter.click(ctx.mc(), menu, 2, 0, ContainerInput.QUICK_MOVE);
        waitTicks = 1;
        stage = Stage.TRADE_SETTLE;
        return false;
    }

    private boolean tradeSettle() {
        if (waitTicks-- > 0) {
            return false;
        }
        if (menuGone()) {
            finish("menu_closed", hint("the merchant screen closed during the trade"));
            return true;
        }
        tradesDone++;
        if (menu.getSlot(2).getItem().isEmpty()) {
            if (tradesDone >= plannedTrades) {
                finishTrade(null, null);
                return true;
            }
            stage = Stage.TRADE_SELECT;
            return false;
        }
        finishTrade("partial", "the trade result could not be moved into the inventory; free some space");
        return true;
    }

    /** Ends a trade run with the accumulated counters, optionally closing the menu. */
    private void finishTrade(String failureStatus, String hint) {
        MerchantOffers offers = menu.getOffers();
        boolean stillOut = index < offers.size() && offers.get(index).isOutOfStock();
        int remainingUses = index < offers.size()
                ? Math.max(0, offers.get(index).getMaxUses() - offers.get(index).getUses())
                : 0;
        JsonObject data = baseData();
        String status = failureStatus;
        boolean ok = status == null;
        if (status == null) {
            status = partial || tradesDone < requestedTrades ? "partial" : "done";
            ok = "done".equals(status);
        }
        data.addProperty("status", status);
        data.addProperty("ok", ok);
        data.addProperty("trades", tradesDone);
        data.add("consumed", costsJson(mapToCosts(consumed)));
        data.add("received", costsJson(mapToCosts(received)));
        data.addProperty("outOfStock", stillOut);
        data.addProperty("remainingUses", remainingUses);
        data.addProperty("openedByTool", openedByTool);
        if (hint != null) {
            data.addProperty("hint", hint);
        } else if (!ok && partial) {
            data.addProperty("hint", "requested " + requestedTrades + " trades but only " + plannedTrades
                    + " were available");
        }
        if (ok && openedByTool && !keepOpen) {
            pendingStatus = status;
            pending = data;
            pendingOk = true;
            ctx.menu().close(ctx.mc());
            closeWait = 60;
            stage = Stage.CLOSE;
            return;
        }
        sendResult(status, ok, data);
        stage = Stage.DONE;
    }

    private boolean closeStage() {
        var player = requirePlayer(ctx.mc());
        if (player.containerMenu == player.inventoryMenu || closeWait-- <= 0) {
            sendResult(pendingStatus, pendingOk, pending);
            stage = Stage.DONE;
            return true;
        }
        return false;
    }

    private void finish(String status, JsonObject data) {
        finishWith(status, false, data, null);
    }

    private JsonObject hint(String hint) {
        JsonObject data = baseData();
        if (hint != null) {
            data.addProperty("hint", hint);
        }
        return data;
    }

    private void finishWith(String status, boolean ok, JsonObject data, String hint) {
        data.addProperty("status", status);
        data.addProperty("ok", ok);
        data.addProperty("openedByTool", openedByTool);
        if (hint != null) {
            data.addProperty("hint", hint);
        }
        sendResult(status, ok, data);
        stage = Stage.DONE;
    }

    private JsonObject baseData() {
        JsonObject data = new JsonObject();
        data.addProperty("requestedTrades", requestedTrades);
        data.addProperty("trades", tradesDone);
        return data;
    }

    private JsonObject merchantJson() {
        JsonObject json = new JsonObject();
        json.addProperty("name", merchantEntity.getName().getString());
        if (merchantEntity instanceof Villager villager) {
            var profession = villager.getVillagerData().profession();
            String id = profession.unwrapKey()
                    .map(key -> key.identifier().toString())
                    .orElse("minecraft:none");
            json.addProperty("profession", id);
            json.addProperty("level", villager.getVillagerData().level());
        }
        json.addProperty("uuid", merchantEntity.getUUID().toString());
        return json;
    }

    private JsonArray offersJson(MerchantOffers offers) {
        JsonArray array = new JsonArray();
        for (int i = 0; i < offers.size(); i++) {
            array.add(offerJson(i, offers.get(i)));
        }
        return array;
    }

    private JsonObject offerJson(int offerIndex, MerchantOffer offer) {
        JsonObject json = new JsonObject();
        json.addProperty("index", offerIndex);
        json.add("costA", stackJson(offer.getCostA()));
        json.add("costB", stackJson(offer.getCostB()));
        json.add("result", stackJson(offer.getResult()));
        json.addProperty("uses", offer.getUses());
        json.addProperty("maxUses", offer.getMaxUses());
        json.addProperty("xp", offer.getXp());
        json.addProperty("outOfStock", offer.isOutOfStock());
        json.addProperty("demand", offer.getDemand());
        json.addProperty("specialPriceDiff", offer.getSpecialPriceDiff());
        return json;
    }

    private static String fingerprint(MerchantOffer offer) {
        return InventoryAdapter.itemId(offer.getCostA()) + "/" + InventoryAdapter.itemId(offer.getCostB())
                + "/" + InventoryAdapter.itemId(offer.getResult()) + "/" + offer.getResult().getCount();
    }

    private static List<TradeMath.Cost> costs(MerchantOffer offer) {
        List<TradeMath.Cost> costs = new ArrayList<>();
        ItemStack costA = offer.getCostA();
        if (!costA.isEmpty()) {
            costs.add(new TradeMath.Cost(InventoryAdapter.itemId(costA), costA.getCount()));
        }
        ItemStack costB = offer.getCostB();
        if (!costB.isEmpty()) {
            costs.add(new TradeMath.Cost(InventoryAdapter.itemId(costB), costB.getCount()));
        }
        return costs;
    }

    private Map<String, Integer> inventory() {
        var player = requirePlayer(ctx.mc());
        Map<String, Integer> counts = new LinkedHashMap<>();
        for (var slot : player.inventoryMenu.slots) {
            ItemStack stack = slot.getItem();
            if (!stack.isEmpty()) {
                counts.merge(InventoryAdapter.itemId(stack), stack.getCount(), Integer::sum);
            }
        }
        return counts;
    }

    private static List<TradeMath.Cost> mapToCosts(Map<String, Integer> map) {
        List<TradeMath.Cost> costs = new ArrayList<>();
        map.forEach((item, count) -> costs.add(new TradeMath.Cost(item, count)));
        return costs;
    }

    private static JsonArray costsJson(List<TradeMath.Cost> costs) {
        JsonArray array = new JsonArray();
        for (TradeMath.Cost cost : costs) {
            JsonObject json = new JsonObject();
            json.addProperty("item", cost.item());
            json.addProperty("count", cost.count());
            array.add(json);
        }
        return array;
    }

    private static JsonObject stackJson(ItemStack stack) {
        if (stack.isEmpty()) {
            return null;
        }
        JsonObject json = new JsonObject();
        json.addProperty("item", InventoryAdapter.itemId(stack));
        json.addProperty("count", stack.getCount());
        return json;
    }

    private boolean menuGone() {
        var player = ctx.mc().player;
        return menu == null || player == null || player.containerMenu != menu;
    }

    private static net.minecraft.client.player.LocalPlayer requirePlayer(Minecraft mc) {
        var player = mc.player;
        if (player == null) {
            throw new SurvivalError("no_world", "no world is loaded");
        }
        return player;
    }
}
