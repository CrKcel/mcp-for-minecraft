package crkcel.mcpForMinecraft.client.chat;

import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.net.McpWebSocketServer;
import crkcel.mcpForMinecraft.client.net.Responses;
import crkcel.mcpForMinecraft.client.survival.JsonArgs;
import crkcel.mcpForMinecraft.client.util.Format;
import net.minecraft.client.Minecraft;
import net.minecraft.client.multiplayer.ClientPacketListener;
import org.java_websocket.WebSocket;

/**
 * Chat sending driven from the MCP bridge: public chat through the vanilla
 * chat-signing path, private messages through /msg. Reporting is local only —
 * accepted means the client handed the message to the connection.
 */
public final class ChatService {
    private static final int MAX_MESSAGE_LENGTH = 256;
    private static final String TARGET_PATTERN = "[A-Za-z0-9_]{1,16}";

    private final Minecraft mc;
    private final McpWebSocketServer server;

    public ChatService(Minecraft mc, McpWebSocketServer server) {
        this.mc = mc;
        this.server = server;
    }

    public void handle(WebSocket connection, JsonObject message) {
        String requestId = Responses.requestId(message);
        String op = JsonArgs.string(message, "op");
        if (!"send".equals(op)) {
            server.send(connection, Responses.error(
                    requestId, "invalid_chat_op", "op must be 'send'"));
            return;
        }
        String text;
        String target;
        try {
            text = JsonArgs.string(message, "message");
            target = JsonArgs.string(message, "target");
        } catch (RuntimeException e) {
            server.send(connection, Responses.error(requestId, "invalid_chat", e.getMessage()));
            return;
        }
        if (text == null || text.isBlank()) {
            server.send(connection, Responses.error(requestId, "invalid_chat", "message is empty"));
            return;
        }
        text = text.trim();
        if (text.indexOf('\n') >= 0 || text.indexOf('\r') >= 0) {
            server.send(connection, Responses.error(
                    requestId, "invalid_chat", "message must be a single line"));
            return;
        }
        if (text.length() > MAX_MESSAGE_LENGTH) {
            server.send(connection, Responses.error(requestId, "invalid_chat",
                    "message is longer than " + MAX_MESSAGE_LENGTH + " characters"));
            return;
        }
        if (text.startsWith("/")) {
            server.send(connection, Responses.error(requestId, "invalid_chat",
                    "send_chat sends chat, not commands; use run_command for '/' commands"));
            return;
        }
        if (target != null && !target.matches(TARGET_PATTERN)) {
            server.send(connection, Responses.error(requestId, "invalid_target",
                    "target must be a player name ([A-Za-z0-9_]{1,16})"));
            return;
        }
        String finalText = text;
        mc.execute(() -> send(connection, requestId, finalText, target));
    }

    private void send(WebSocket connection, String requestId, String message, String target) {
        if (mc.player == null || mc.level == null) {
            server.send(connection, Responses.error(requestId, "no_world", "no world is loaded"));
            return;
        }
        ClientPacketListener listener = mc.getConnection();
        if (listener == null) {
            server.send(connection, Responses.error(
                    requestId, "not_connected", "not connected to a server"));
            return;
        }
        try {
            if (target == null) {
                listener.sendChat(message);
            } else {
                listener.sendCommand("msg " + target + " " + message);
            }
        } catch (RuntimeException e) {
            server.send(connection, Responses.error(
                    requestId, "chat_send_failed", "could not send the message: " + Format.describe(e)));
            return;
        }
        JsonObject result = new JsonObject();
        result.addProperty("type", "chatResult");
        if (requestId != null) {
            result.addProperty("requestId", requestId);
        }
        result.addProperty("accepted", true);
        result.addProperty("mode", target == null ? "public" : "private");
        if (target != null) {
            result.addProperty("target", target);
        }
        server.send(connection, result);
    }
}
