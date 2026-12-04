package crkcel.mcpForMinecraft.client.survival.task;

import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.survival.SurvivalActions;
import net.minecraft.client.Minecraft;
import org.java_websocket.WebSocket;

/**
 * One sustained survival action (walk/follow/attack/dig/useItem). Exactly one
 * task runs at a time; the owning service drives {@link #tick()} once per client
 * tick and sends the result exactly once.
 */
public abstract class Task {
    protected final TaskContext ctx;
    final WebSocket connection;
    final String requestId;
    final String op;
    final long deadline;
    long startedTick;
    boolean pauseHeld;

    protected Task(TaskContext ctx, WebSocket connection, String requestId, String op, long deadline) {
        this.ctx = ctx;
        this.connection = connection;
        this.requestId = requestId;
        this.op = op;
        this.deadline = deadline;
    }

    /** @return true when finished (the result has been sent). */
    public abstract boolean tick();

    /** Releases task-held resources (keys, Baritone); the result is sent separately. */
    public void interrupt() {
        ctx.keys().release(ctx.mc());
    }

    /** Human-readable task description for status payloads. */
    public String describe() {
        return null;
    }

    public final String op() {
        return op;
    }

    public final long startedTick() {
        return startedTick;
    }

    /** Marks when the task started (called once by the service when accepted). */
    public void markStarted(long tick) {
        this.startedTick = tick;
    }

    public final boolean isPauseHeld() {
        return pauseHeld;
    }

    /** Records that this task acquired a pause-guard hold (released by the service). */
    public void holdPause() {
        this.pauseHeld = true;
    }

    public void sendResult(String status, boolean ok, JsonObject data) {
        JsonObject json = SurvivalActions.actionResult(requestId, op);
        json.addProperty("status", status);
        json.addProperty("ok", ok);
        json.addProperty("ticksActive", ctx.ticks() - startedTick);
        if (data != null) {
            for (var entry : data.entrySet()) {
                json.add(entry.getKey(), entry.getValue());
            }
        }
        ctx.ws().send(connection, json);
    }

    protected boolean expired() {
        return ctx.ticks() >= deadline;
    }
}
