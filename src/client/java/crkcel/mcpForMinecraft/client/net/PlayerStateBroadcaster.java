package crkcel.mcpForMinecraft.client.net;

import com.google.gson.JsonObject;
import net.minecraft.client.Minecraft;
import org.java_websocket.WebSocket;

/**
 * Pushes the minimal disclosure-relevant state (world membership and game mode)
 * to the MCP server. A snapshot is sent to every connection right after the
 * handshake, and {@link #tick()} broadcasts a new snapshot whenever the state
 * changes, so the server can switch tool sets without polling. The per-tick work
 * is a couple of client-thread field reads; no JSON or message is built unless the
 * state actually changes.
 */
public final class PlayerStateBroadcaster {
    private final Minecraft mc;
    private final McpWebSocketServer server;
    private String lastSignature;

    public PlayerStateBroadcaster(Minecraft mc, McpWebSocketServer server) {
        this.mc = mc;
        this.server = server;
    }

    /** Sends the current state to one freshly authenticated connection. */
    public void sendInitial(WebSocket connection) {
        // The handshake runs on the websocket thread; marshal the state read.
        mc.execute(() -> server.send(connection, snapshot()));
    }

    /** Called every client tick; broadcasts only when world membership/game mode changes. */
    public void tick() {
        String signature = signature();
        if (signature.equals(lastSignature)) {
            return;
        }
        lastSignature = signature;
        server.broadcast(snapshot());
    }

    private String signature() {
        boolean inWorld = mc.player != null && mc.level != null;
        String gameMode = inWorld && mc.gameMode != null ? mc.gameMode.getPlayerMode().getName() : "";
        return inWorld + "|" + gameMode;
    }

    private JsonObject snapshot() {
        JsonObject state = new JsonObject();
        state.addProperty("type", "playerStateChanged");
        boolean inWorld = mc.player != null && mc.level != null;
        state.addProperty("inWorld", inWorld);
        if (inWorld) {
            state.addProperty("gameMode",
                    mc.gameMode != null ? mc.gameMode.getPlayerMode().getName() : "unknown");
            state.addProperty("creative", mc.player.isCreative());
            state.addProperty("spectator", mc.player.isSpectator());
        }
        return state;
    }
}
