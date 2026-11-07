package crkcel.mcpForMinecraft.client.survival.task;

import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.survival.JsonArgs;
import crkcel.mcpForMinecraft.client.survival.SurvivalActions;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.phys.Vec3;
import org.java_websocket.WebSocket;

/** Breaks one block with survival timing (hold-attack progress, not setblock). */
public final class DigTask extends Task {
    public static final int DEFAULT_TICKS = 400;
    public static final int MAX_TICKS = 1200;

    final BlockPos pos;
    final Direction face;
    final String blockId;
    private final String describe;

    public DigTask(TaskContext ctx, WebSocket connection, String requestId, JsonObject message) {
        super(ctx, connection, requestId, "dig",
                ctx.ticks() + JsonArgs.bounded(message, "timeoutTicks", DEFAULT_TICKS, MAX_TICKS));
        this.pos = ctx.blockPos(message);
        if (ctx.mc().level.getBlockState(pos).isAir()) {
            throw new IllegalArgumentException("target block is already air");
        }
        this.face = ctx.parseDirection(JsonArgs.string(message, "face"), pos, false);
        this.blockId = ctx.mc().level.getBlockState(pos).getBlock().getName().getString();
        this.describe = "digging " + blockId + " at " + pos.toShortString();
    }

    @Override
    public String describe() {
        return describe;
    }

    @Override
    public boolean tick() {
        if (ctx.mc().level.getBlockState(pos).isAir()) {
            sendResult("done", true, doneData());
            return true;
        }
        if (expired()) {
            ctx.mc().gameMode.stopDestroyBlock();
            JsonObject data = doneData();
            data.addProperty("hint",
                    "Timed out; the block needs a better tool, or the position is out of reach.");
            sendResult("timeout", false, data);
            return true;
        }
        Vec3 center = Vec3.atCenterOf(pos);
        SurvivalActions.lookAt(ctx.mc().player, center.x, center.y, center.z);
        Direction clickedFace = face != null ? face : ctx.faceTowardPlayer(pos);
        if (ctx.mc().gameMode.isDestroying()) {
            ctx.mc().gameMode.continueDestroyBlock(pos, clickedFace);
        } else {
            ctx.mc().gameMode.startDestroyBlock(pos, clickedFace);
        }
        ctx.mc().player.swing(InteractionHand.MAIN_HAND);
        return false;
    }

    private JsonObject doneData() {
        JsonObject data = new JsonObject();
        data.addProperty("block", blockId);
        data.addProperty("position", pos.toString());
        return data;
    }

    @Override
    public void interrupt() {
        ctx.mc().gameMode.stopDestroyBlock();
        ctx.keys().release(ctx.mc());
    }
}
