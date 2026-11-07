package crkcel.mcpForMinecraft.client.survival.task;

import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.survival.JsonArgs;
import crkcel.mcpForMinecraft.client.survival.SurvivalActions;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.InteractionResult;
import net.minecraft.world.item.ItemStack;
import org.java_websocket.WebSocket;

/** Uses (holds right-click on) the held item: eating, drinking, shields, bows. */
public final class UseItemTask extends Task {
    public static final int DEFAULT_TICKS = 60;
    public static final int MAX_TICKS = 600;

    final int duration;
    final InteractionHand hand;

    private int elapsed;
    private InteractionResult startResult;

    public UseItemTask(TaskContext ctx, WebSocket connection, String requestId, JsonObject message) {
        super(ctx, connection, requestId, "useItem",
                ctx.ticks() + JsonArgs.bounded(message, "ticks", DEFAULT_TICKS, MAX_TICKS));
        this.duration = JsonArgs.bounded(message, "ticks", DEFAULT_TICKS, MAX_TICKS);
        this.hand = "offhand".equals(JsonArgs.string(message, "hand"))
                ? InteractionHand.OFF_HAND
                : InteractionHand.MAIN_HAND;
    }

    @Override
    public String describe() {
        return "using " + (ctx.mc().player == null ? "?" : heldName());
    }

    private String heldName() {
        ItemStack stack = hand == InteractionHand.OFF_HAND
                ? ctx.mc().player.getOffhandItem()
                : ctx.mc().player.getMainHandItem();
        return stack.isEmpty() ? "nothing" : stack.getHoverName().getString();
    }

    @Override
    public boolean tick() {
        if (elapsed == 0) {
            startResult = ctx.mc().gameMode.useItem(ctx.mc().player, hand);
            if (startResult == InteractionResult.FAIL) {
                JsonObject data = new JsonObject();
                data.addProperty("item", heldName());
                data.addProperty("hint",
                        "The item refused interaction (empty hand, wrong context, or already full).");
                sendResult("failed", false, data);
                return true;
            }
        }
        elapsed++;
        ctx.keys().holdUse(ctx.mc(), true);
        boolean finishedUsing = elapsed > 2 && !ctx.mc().player.isUsingItem();
        if (elapsed >= duration || finishedUsing) {
            ctx.keys().holdUse(ctx.mc(), false);
            if (ctx.mc().player.isUsingItem()) {
                ctx.mc().player.releaseUsingItem();
            }
            JsonObject data = new JsonObject();
            data.addProperty("item", heldName());
            data.addProperty("usedTicks", elapsed);
            data.addProperty("interaction", SurvivalActions.resultString(startResult));
            sendResult("done", true, data);
            return true;
        }
        return false;
    }

    @Override
    public void interrupt() {
        ctx.keys().holdUse(ctx.mc(), false);
        if (ctx.mc().player != null && ctx.mc().player.isUsingItem()) {
            ctx.mc().player.releaseUsingItem();
        }
    }
}
