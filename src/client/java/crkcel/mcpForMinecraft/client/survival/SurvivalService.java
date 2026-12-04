package crkcel.mcpForMinecraft.client.survival;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.net.McpWebSocketServer;
import crkcel.mcpForMinecraft.client.net.Responses;
import crkcel.mcpForMinecraft.client.survival.container.ContainerOpenTask;
import crkcel.mcpForMinecraft.client.survival.container.ContainerService;
import crkcel.mcpForMinecraft.client.survival.container.TransferTask;
import crkcel.mcpForMinecraft.client.survival.craft.CraftTask;
import crkcel.mcpForMinecraft.client.survival.craft.RecipeCatalog;
import crkcel.mcpForMinecraft.client.survival.equipment.EquipmentService;
import crkcel.mcpForMinecraft.client.survival.equipment.EquipmentTask;
import crkcel.mcpForMinecraft.client.survival.menu.MenuReport;
import crkcel.mcpForMinecraft.client.survival.menu.MenuSession;
import crkcel.mcpForMinecraft.client.survival.task.AttackTask;
import crkcel.mcpForMinecraft.client.survival.task.BaritoneTask;
import crkcel.mcpForMinecraft.client.survival.task.DigTask;
import crkcel.mcpForMinecraft.client.survival.task.FollowTask;
import crkcel.mcpForMinecraft.client.survival.task.MovementKeys;
import crkcel.mcpForMinecraft.client.survival.task.Task;
import crkcel.mcpForMinecraft.client.survival.task.TaskContext;
import crkcel.mcpForMinecraft.client.survival.task.UseItemTask;
import crkcel.mcpForMinecraft.client.survival.task.WalkTask;
import crkcel.mcpForMinecraft.client.survival.trade.TradeTask;
import crkcel.mcpForMinecraft.client.survival.workstation.WorkstationTask;
import crkcel.mcpForMinecraft.client.util.GamePauseGuard;
import net.minecraft.client.Minecraft;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.world.entity.Entity;
import org.java_websocket.WebSocket;

/**
 * Survival-mode toolkit driven from the MCP bridge: op dispatch and the
 * single-sustained-task lifecycle. Instant ops live in {@link SurvivalActions},
 * the read models in {@link SurvivalStatus} and the task hierarchy in
 * {@code survival.task}. Everything runs on the client thread.
 */
public final class SurvivalService implements TaskContext {
    /** Beyond this the "auto" engine prefers Baritone; native steering is for line-of-sight. */
    private static final double BARITONE_AUTO_DISTANCE = 48;

    private final Minecraft mc;
    private final McpWebSocketServer ws;
    private final GamePauseGuard pauseGuard;
    private final SurvivalActions actions;
    private final SurvivalStatus status;
    private final MenuSession menu = new MenuSession();
    private final ContainerService containers;
    private final MovementKeys keys = new MovementKeys();
    private Task task;
    private long ticks;

    public SurvivalService(Minecraft mc, McpWebSocketServer ws, GamePauseGuard pauseGuard) {
        this.mc = mc;
        this.ws = ws;
        this.pauseGuard = pauseGuard;
        this.actions = new SurvivalActions(mc, ws);
        this.status = new SurvivalStatus(mc);
        this.containers = new ContainerService(mc, menu);
    }

    public void handle(WebSocket connection, JsonObject message) {
        String requestId = message.has("requestId") && !message.get("requestId").isJsonNull()
                ? message.get("requestId").getAsString()
                : null;
        String op = JsonArgs.string(message, "op");
        mc.execute(() -> run(connection, requestId, op, message));
    }

    private void run(WebSocket connection, String requestId, String op, JsonObject message) {
        if (op == null || op.isBlank()) {
            ws.send(connection, Responses.error(requestId, "invalid_survival_op", "missing 'op'"));
            return;
        }
        if (mc.player == null || mc.level == null) {
            ws.send(connection, Responses.error(requestId, "no_world", "no world is loaded"));
            return;
        }
        try {
            switch (op) {
                case "state" -> ws.send(connection, status.stateResult(requestId, activeAction(), ticks, openMenuJson()));
                case "scan" -> ws.send(connection, status.scanResult(requestId, message));
                case "inventory" -> {
                    JsonObject result = new JsonObject();
                    result.addProperty("type", "survivalInventoryResult");
                    if (requestId != null) {
                        result.addProperty("requestId", requestId);
                    }
                    result.add("inventory", InventoryAdapter.describeInventory(mc));
                    ws.send(connection, result);
                }
                case "inventoryAction" -> {
                    JsonObject payload = InventoryAdapter.runAction(mc, message);
                    payload.addProperty("type", "survivalActionResult");
                    if (requestId != null) {
                        payload.addProperty("requestId", requestId);
                    }
                    ws.send(connection, payload);
                }
                case "recipeQuery" -> ws.send(connection, survivalRecipeResult(requestId,
                        RecipeCatalog.query(mc, message)));
                case "craft" -> startTask(new CraftTask(this, connection, requestId, message));
                case "containerOpen" -> startTask(new ContainerOpenTask(this, connection, requestId, message));
                case "containerRead" -> ws.send(connection, containers.read(requestId));
                case "containerClose" -> ws.send(connection, containers.close(requestId));
                case "containerTransfer" -> startTask(new TransferTask(this, connection, requestId, message));
                case "workstation" -> startTask(new WorkstationTask(this, connection, requestId, message));
                case "villager" -> startTask(new TradeTask(this, connection, requestId, message));
                case "equipmentState" -> ws.send(connection, EquipmentService.state(mc, requestId));
                case "equipmentAction" -> startTask(new EquipmentTask(this, connection, requestId, message));
                case "look" -> actions.look(connection, requestId, message);
                case "place" -> actions.place(connection, requestId, message);
                case "interactBlock" -> actions.interactBlock(connection, requestId, message);
                case "interactEntity" -> actions.interactEntity(connection, requestId, message);
                case "stop" -> {
                    String cancelled = cancelTask("stopped");
                    boolean closedScreen = menu.closeIfOwned(mc);
                    JsonObject result = SurvivalActions.actionResult(requestId, "stop");
                    result.addProperty("cancelledAction", cancelled == null ? "" : cancelled);
                    result.addProperty("closedScreen", closedScreen);
                    ws.send(connection, result);
                }
                case "walk" -> startWalk(connection, requestId, message);
                case "follow" -> startTask(new FollowTask(this, connection, requestId, message));
                case "attack" -> startTask(new AttackTask(this, connection, requestId, message));
                case "dig" -> startTask(new DigTask(this, connection, requestId, message));
                case "useItem" -> startTask(new UseItemTask(this, connection, requestId, message));
                default -> ws.send(connection, Responses.error(
                        requestId, "unknown_survival_op", "unknown op '" + op + "'"));
            }
        } catch (SurvivalError e) {
            ws.send(connection, Responses.error(requestId, e.code(), e.getMessage()));
        } catch (IllegalArgumentException e) {
            ws.send(connection, Responses.error(requestId, "invalid_survival_args", e.getMessage()));
        } catch (RuntimeException e) {
            ws.send(connection, Responses.error(
                    requestId, "survival_failed",
                    e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()));
        }
    }

    private void startWalk(WebSocket connection, String requestId, JsonObject message) {
        String engine = JsonArgs.string(message, "engine");
        boolean wantBaritone;
        if (engine == null || "auto".equals(engine)) {
            JsonArray target = message.getAsJsonArray("target");
            double dx = target.get(0).getAsDouble() - mc.player.getX();
            double dz = target.get(2).getAsDouble() - mc.player.getZ();
            wantBaritone = Math.sqrt(dx * dx + dz * dz) > BARITONE_AUTO_DISTANCE;
        } else if ("baritone".equals(engine)) {
            wantBaritone = true;
        } else if ("native".equals(engine)) {
            wantBaritone = false;
        } else {
            throw new IllegalArgumentException("engine must be auto, native or baritone");
        }
        if (wantBaritone && BaritoneCompat.available()) {
            startTask(new BaritoneTask(this, connection, requestId, message));
            return;
        }
        if (wantBaritone && "baritone".equals(engine)) {
            throw new IllegalArgumentException(
                    "Baritone is not installed; install it as a companion mod or use engine \"native\"");
        }
        startTask(new WalkTask(this, connection, requestId, message));
    }

    // ---------------------------------------------------------------- task loop

    public void tick() {
        ticks++;
        menu.tick(mc, ticks);
        if (task == null) {
            return;
        }
        if (mc.player == null || mc.level == null) {
            finishTask("left_world", false, null);
            clearTask();
            return;
        }
        if (task.tick()) {
            clearTask();
        }
    }

    private void startTask(Task next) {
        if (task != null) {
            cancelTask("replaced");
        }
        task = next;
        next.markStarted(ticks);
        if (mc.isPaused() || (mc.getSingleplayerServer() != null && mc.getSingleplayerServer().isPaused())) {
            pauseGuard.acquire();
            next.holdPause();
        }
    }

    /** Sends the task's final result; returns the cancelled op name or null. */
    private String cancelTask(String status) {
        Task current = task;
        if (current == null) {
            return null;
        }
        current.interrupt();
        current.sendResult(status, false, null);
        clearTask();
        return current.op();
    }

    private void finishTask(String status, boolean ok, JsonObject data) {
        task.interrupt();
        task.sendResult(status, ok, data);
    }

    private void clearTask() {
        keys.release(mc);
        if (task != null && task.isPauseHeld()) {
            pauseGuard.release();
        }
        task = null;
    }

    public void onBridgeDisconnect() {
        mc.execute(this::abortAll);
    }

    public void onGameDisconnect() {
        abortAll();
    }

    private void abortAll() {
        if (task != null) {
            task.interrupt();
            clearTask();
        } else {
            keys.release(mc);
        }
        menu.closeIfOwned(mc);
        menu.reset();
        BaritoneCompat.stop();
    }

    private JsonObject openMenuJson() {
        if (!menu.isOpen()) {
            return null;
        }
        var current = menu.current(mc);
        if (current == null) {
            return null;
        }
        JsonObject json = new JsonObject();
        json.addProperty("kind", menu.kind().id());
        json.addProperty("title", menu.title());
        json.addProperty("containerId", current.containerId);
        json.addProperty("slots", current.slots.size());
        json.addProperty("openedByTool", menu.openedByTool());
        return json;
    }

    private static JsonObject survivalRecipeResult(String requestId, JsonObject body) {
        JsonObject result = new JsonObject();
        result.addProperty("type", "survivalRecipeResult");
        if (requestId != null) {
            result.addProperty("requestId", requestId);
        }
        for (var entry : body.entrySet()) {
            result.add(entry.getKey(), entry.getValue());
        }
        return result;
    }

    /** The current task as the status read-model sees it, or null when idle. */
    private SurvivalStatus.ActiveAction activeAction() {
        Task current = task;
        if (current == null) {
            return null;
        }
        return new SurvivalStatus.ActiveAction() {
            @Override
            public String op() {
                return current.op();
            }

            @Override
            public long startedTick() {
                return current.startedTick();
            }

            @Override
            public String describe() {
                return current.describe();
            }
        };
    }

    // ---------------------------------------------------------------- TaskContext

    @Override
    public Minecraft mc() {
        return mc;
    }

    @Override
    public McpWebSocketServer ws() {
        return ws;
    }

    @Override
    public MovementKeys keys() {
        return keys;
    }

    @Override
    public MenuSession menu() {
        return menu;
    }

    @Override
    public long ticks() {
        return ticks;
    }

    @Override
    public Entity resolveEntity(JsonObject message) {
        return SurvivalActions.resolveEntity(mc, message);
    }

    @Override
    public Direction parseDirection(String name, BlockPos pos, boolean forPlacement) {
        return SurvivalActions.parseDirection(mc, name, pos, forPlacement);
    }

    @Override
    public BlockPos blockPos(JsonObject message) {
        return SurvivalActions.blockPos(message);
    }

    @Override
    public Direction faceTowardPlayer(BlockPos pos) {
        return SurvivalActions.faceTowardPlayer(mc, pos);
    }
}
