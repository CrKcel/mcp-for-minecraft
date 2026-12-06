package crkcel.mcpForMinecraft.client.survival.task;

import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.survival.InventoryAdapter;
import crkcel.mcpForMinecraft.client.survival.JsonArgs;
import crkcel.mcpForMinecraft.client.survival.SurvivalActions;
import crkcel.mcpForMinecraft.client.survival.SurvivalError;
import crkcel.mcpForMinecraft.client.survival.equipment.EquipmentService;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.inventory.ContainerInput;
import net.minecraft.world.phys.Vec3;
import org.java_websocket.WebSocket;

/** Breaks one block with survival timing (hold-attack progress, not setblock). */
@SuppressWarnings("resource")
public final class DigTask extends Task {
    public static final int DEFAULT_TICKS = 400;
    public static final int MAX_TICKS = 1200;

    final BlockPos pos;
    final Direction face;
    final String blockId;
    private final String describe;
    private final boolean autoTool;
    private boolean toolChecked;
    private boolean autoToolSwitched;
    private int pendingSwapSource = -1;
    private String toolUsed;

    public DigTask(TaskContext ctx, WebSocket connection, String requestId, JsonObject message) {
        super(ctx, connection, requestId, "dig",
                ctx.ticks() + JsonArgs.bounded(message, "timeoutTicks", DEFAULT_TICKS, MAX_TICKS));
        this.pos = ctx.blockPos(message);
        var level = ctx.mc().level;
        if (level == null) {
            throw new SurvivalError("no_world", "no world is loaded");
        }
        if (level.getBlockState(pos).isAir()) {
            throw new IllegalArgumentException("target block is already air");
        }
        this.face = ctx.parseDirection(JsonArgs.string(message, "face"), pos, false);
        this.blockId = level.getBlockState(pos).getBlock().getName().getString();
        this.autoTool = JsonArgs.flag(message, "autoTool", false);
        this.describe = "digging " + blockId + " at " + pos.toShortString();
    }

    @Override
    public String describe() {
        return describe;
    }

    @Override
    public boolean tick() {
        var mc = ctx.mc();
        var player = mc.player;
        var level = mc.level;
        var gameMode = mc.gameMode;
        if (player == null || level == null || gameMode == null) {
            sendResult("left_world", false, null);
            return true;
        }
        if (autoTool && !toolChecked) {
            if (!selectBestTool()) {
                return false;
            }
        }
        if (level.getBlockState(pos).isAir()) {
            sendResult("done", true, doneData());
            return true;
        }
        if (expired()) {
            gameMode.stopDestroyBlock();
            JsonObject data = doneData();
            data.addProperty("hint",
                    "Timed out; the block needs a better tool, or the position is out of reach.");
            sendResult("timeout", false, data);
            return true;
        }
        Vec3 center = Vec3.atCenterOf(pos);
        SurvivalActions.lookAt(player, center.x, center.y, center.z);
        Direction clickedFace = face != null ? face : ctx.faceTowardPlayer(pos);
        if (gameMode.isDestroying()) {
            gameMode.continueDestroyBlock(pos, clickedFace);
        } else {
            gameMode.startDestroyBlock(pos, clickedFace);
        }
        player.swing(InteractionHand.MAIN_HAND);
        return false;
    }

    private JsonObject doneData() {
        JsonObject data = new JsonObject();
        data.addProperty("block", blockId);
        data.addProperty("position", pos.toString());
        if (toolUsed != null) {
            data.addProperty("toolUsed", toolUsed);
            data.addProperty("autoToolSwitched", autoToolSwitched);
        }
        return data;
    }

    /**
     * Picks the best correct tool for the target block. Returns false while a
     * hotbar swap is in flight so the dig starts on the next tick.
     */
    private boolean selectBestTool() {
        var minecraft = ctx.mc();
        var player = minecraft.player;
        var level = minecraft.level;
        if (player == null || level == null) {
            return false;
        }
        if (pendingSwapSource >= 0) {
            int selected = player.getInventory().getSelectedSlot();
            InventoryAdapter.click(minecraft, player.inventoryMenu,
                    pendingSwapSource, selected, ContainerInput.SWAP);
            pendingSwapSource = -1;
            toolChecked = true;
            return false;
        }
        var best = EquipmentService.bestTool(minecraft, level.getBlockState(pos));
        if (best != null && best.score() >= 10000.0) {
            int hotbar = InventoryAdapter.hotbarIndex(best.menuSlot());
            if (hotbar >= 0) {
                if (hotbar != player.getInventory().getSelectedSlot()) {
                    SurvivalActions.selectHotbarSlot(minecraft, hotbar);
                    autoToolSwitched = true;
                }
                toolUsed = InventoryAdapter.itemId(player.getInventory().getSelectedItem());
                toolChecked = true;
                return true;
            }
            // Move the tool into the selected hotbar slot; the swap lands next tick.
            pendingSwapSource = best.menuSlot();
            autoToolSwitched = true;
            toolUsed = InventoryAdapter.itemId(best.stack());
            return false;
        }
        toolUsed = InventoryAdapter.itemId(player.getInventory().getSelectedItem());
        toolChecked = true;
        return true;
    }

    @Override
    public void interrupt() {
        var gameMode = ctx.mc().gameMode;
        if (gameMode != null) {
            gameMode.stopDestroyBlock();
        }
        ctx.keys().release(ctx.mc());
    }
}
