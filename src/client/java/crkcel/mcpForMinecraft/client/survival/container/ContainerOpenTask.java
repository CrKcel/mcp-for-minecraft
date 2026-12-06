package crkcel.mcpForMinecraft.client.survival.container;

import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.survival.JsonArgs;
import crkcel.mcpForMinecraft.client.survival.SurvivalError;
import crkcel.mcpForMinecraft.client.survival.menu.MenuReport;
import crkcel.mcpForMinecraft.client.survival.task.Task;
import crkcel.mcpForMinecraft.client.survival.task.TaskContext;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.world.inventory.AbstractContainerMenu;
import org.java_websocket.WebSocket;

/**
 * Opens one block container and reports its slots. The menu stays open on
 * success so transfer_items / workstation tools can use it; stop_actions closes
 * it because the toolkit opened it.
 */
@SuppressWarnings("resource")
public final class ContainerOpenTask extends Task {
    public static final int DEFAULT_TICKS = 100;

    private final BlockPos pos;

    public ContainerOpenTask(TaskContext ctx, WebSocket connection, String requestId, JsonObject message) {
        super(ctx, connection, requestId, "containerOpen",
                ctx.ticks() + JsonArgs.bounded(message, "timeoutTicks", DEFAULT_TICKS, 400));
        this.pos = ctx.blockPos(message);
        var level = ctx.mc().level;
        if (level == null) {
            throw new SurvivalError("no_world", "no world is loaded");
        }
        if (level.getBlockState(pos).isAir()) {
            throw new IllegalArgumentException("target position has no block");
        }
        String faceName = JsonArgs.string(message, "face");
        Direction face = ctx.parseDirection(faceName, pos, false);
        ctx.menu().beginBlock(ctx.mc(), pos, face, ctx.ticks(),
                JsonArgs.bounded(message, "timeoutTicks", DEFAULT_TICKS, 400));
    }

    @Override
    public String describe() {
        return "opening container at " + pos.toShortString();
    }

    @Override
    public boolean tick() {
        if (ctx.menu().isOpen()) {
            AbstractContainerMenu current = ctx.menu().current(ctx.mc());
            if (current != null) {
                JsonObject data = new JsonObject();
                data.addProperty("status", "open");
                data.add("container", MenuReport.container(
                        current, ctx.menu().kind(), ctx.menu().openedByTool(), ctx.menu().title()));
                JsonObject progress = MenuReport.progress(current);
                if (progress != null) {
                    data.add("progress", progress);
                }
                sendResult("open", true, data);
                return true;
            }
        }
        if (ctx.menu().failureCode() != null) {
            JsonObject data = new JsonObject();
            data.addProperty("hint", ctx.menu().failureHint());
            String code = ctx.menu().failureCode();
            ctx.menu().reset();
            sendResult(code, false, data);
            return true;
        }
        if (expired()) {
            ctx.menu().reset();
            JsonObject data = new JsonObject();
            data.addProperty("hint", "timed out waiting for the container screen");
            sendResult("menu_timeout", false, data);
            return true;
        }
        return false;
    }

    @Override
    public void interrupt() {
        super.interrupt();
    }
}
