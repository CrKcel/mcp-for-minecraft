package crkcel.mcpForMinecraft.client.net;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.util.ClientState;
import crkcel.mcpForMinecraft.client.util.GamePauseGuard;
import net.minecraft.client.Minecraft;
import net.minecraft.core.BlockPos;
import org.java_websocket.WebSocket;

/**
 * Explicit client-sync request: clears the pause screen (so the integrated
 * server resumes and the client keeps ticking), waits a requested number of
 * client ticks and, when a position is given, until its chunk is loaded. The
 * result reports whether the client really caught up; screenshots and build
 * results use it to avoid returning frames that lag behind the placed blocks.
 */
public final class ClientSyncService {
    private static final int DEFAULT_TICKS = 10;
    private static final int MIN_TICKS = 1;
    private static final int MAX_TICKS = 200;
    /** Extra ticks allowed for the server to resume and chunks to load. */
    private static final int EXTRA_TICKS = 20;
    private static final int MIN_MAX_TICKS = 60;

    private final Minecraft mc;
    private final McpWebSocketServer server;
    private final GamePauseGuard pauseGuard;
    private Pending pending;

    public ClientSyncService(Minecraft mc, McpWebSocketServer server, GamePauseGuard pauseGuard) {
        this.mc = mc;
        this.server = server;
        this.pauseGuard = pauseGuard;
    }

    public void handle(WebSocket connection, String requestId, JsonObject message) {
        mc.execute(() -> {
            if (pending != null) {
                server.send(connection, Responses.error(requestId, "sync_in_progress",
                        "a client sync is already in progress"));
                return;
            }
            if (mc.player == null || mc.level == null) {
                server.send(connection, Responses.error(requestId, "not_in_world", "not in a world"));
                return;
            }
            int ticks = readInt(message, "ticks", DEFAULT_TICKS, MIN_TICKS, MAX_TICKS);
            BlockPos pos;
            try {
                pos = readPos(message);
            } catch (RuntimeException e) {
                server.send(connection, Responses.error(requestId, "invalid_pos", "invalid pos: " + e.getMessage()));
                return;
            }
            if (pos != null && !mc.level.isInWorldBounds(pos)) {
                server.send(connection, Responses.error(requestId, "out_of_bounds",
                        "pos is outside the world bounds"));
                return;
            }
            pending = new Pending(connection, requestId, ticks, pos);
            // Closes the pause screen and disables pause-on-lost-focus, so the next
            // client ticks resume the integrated server and flush block updates.
            pauseGuard.acquire();
        });
    }

    public void tick() {
        Pending current = pending;
        if (current == null) {
            return;
        }
        current.waitedTicks++;
        boolean chunkLoaded = current.pos == null || isChunkLoaded(current.pos);
        boolean running = !mc.isPaused() && !ClientState.serverPaused(mc);
        int maxTicks = Math.max(current.requestedTicks + EXTRA_TICKS, MIN_MAX_TICKS);
        if ((current.waitedTicks >= current.requestedTicks && chunkLoaded && running)
                || current.waitedTicks >= maxTicks) {
            finish(current, chunkLoaded);
        }
    }

    /** Bridge/world teardown: drop the pending request and release the pause hold. */
    public void abort() {
        if (pending == null) {
            return;
        }
        pending = null;
        pauseGuard.releaseWithoutRestore();
    }

    private void finish(Pending current, boolean chunkLoaded) {
        pending = null;
        boolean paused = mc.isPaused();
        boolean serverPaused = ClientState.serverPaused(mc);
        boolean inWorld = mc.player != null && mc.level != null;
        boolean clientSynced = inWorld
                && current.waitedTicks >= current.requestedTicks
                && !paused
                && !serverPaused
                && chunkLoaded;
        pauseGuard.releaseWithoutRestore();

        JsonObject result = new JsonObject();
        result.addProperty("type", "clientSyncResult");
        result.addProperty("requestId", current.requestId);
        result.addProperty("clientSynced", clientSynced);
        result.addProperty("requestedTicks", current.requestedTicks);
        result.addProperty("waitedTicks", current.waitedTicks);
        result.addProperty("paused", paused);
        result.addProperty("serverPaused", serverPaused);
        result.addProperty("windowActive", mc.isWindowActive());
        result.addProperty("pauseSuppressed", pauseGuard.isSuppressed());
        if (current.pos == null) {
            result.add("chunkLoaded", null);
        } else {
            result.addProperty("chunkLoaded", chunkLoaded);
        }
        if (!clientSynced) {
            String note;
            if (!inWorld) {
                note = "The world was left while waiting for the client to sync.";
            } else if (!mc.isWindowActive()) {
                note = "The game window is not focused and the client did not catch up; focus the "
                        + "Minecraft window (click it) and retry.";
            } else if (!chunkLoaded) {
                note = "The chunk around the requested position is still not loaded on the client; "
                        + "move the player closer and retry.";
            } else {
                note = "The client did not finish resuming in time; press Esc to leave the pause menu "
                        + "or focus the game window, then retry.";
            }
            result.addProperty("note", note);
        }
        server.send(current.connection, result);
    }

    private boolean isChunkLoaded(BlockPos pos) {
        return mc.level != null
                && mc.level.getChunkSource().getChunkNow(pos.getX() >> 4, pos.getZ() >> 4) != null;
    }

    private static BlockPos readPos(JsonObject message) {
        if (!message.has("pos") || message.get("pos").isJsonNull()) {
            return null;
        }
        JsonArray pos = message.getAsJsonArray("pos");
        if (pos.size() < 3) {
            throw new IllegalArgumentException("expected [x,y,z]");
        }
        return BlockPos.containing(pos.get(0).getAsDouble(), pos.get(1).getAsDouble(), pos.get(2).getAsDouble());
    }

    private static int readInt(JsonObject message, String key, int fallback, int min, int max) {
        if (!message.has(key)) {
            return fallback;
        }
        try {
            return Math.clamp(message.get(key).getAsInt(), min, max);
        } catch (RuntimeException ignored) {
            return fallback;
        }
    }

    private static final class Pending {
        final WebSocket connection;
        final String requestId;
        final int requestedTicks;
        final BlockPos pos;
        int waitedTicks;

        Pending(WebSocket connection, String requestId, int requestedTicks, BlockPos pos) {
            this.connection = connection;
            this.requestId = requestId;
            this.requestedTicks = requestedTicks;
            this.pos = pos;
        }
    }
}
