package crkcel.mcpForMinecraft.client.net;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import net.minecraft.SharedConstants;
import org.java_websocket.WebSocket;
import org.java_websocket.handshake.ClientHandshake;
import org.java_websocket.server.WebSocketServer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

public final class McpWebSocketServer extends WebSocketServer {
    public static final int DEFAULT_PORT = 25585;
    private static final Logger LOGGER = LoggerFactory.getLogger("mcp-for-minecraft/ws");

    private final String token;
    private final Set<WebSocket> authenticated = ConcurrentHashMap.newKeySet();
    private volatile MessageRouter router;

    public McpWebSocketServer(String token) {
        super(new InetSocketAddress("127.0.0.1", DEFAULT_PORT));
        this.token = token;
        setReuseAddr(true);
        setConnectionLostTimeout(30);
    }

    public void setRouter(MessageRouter router) {
        this.router = router;
    }

    @Override
    public void onStart() {
        LOGGER.info("MCP bridge listening on ws://127.0.0.1:{}", DEFAULT_PORT);
    }

    @Override
    public void onOpen(WebSocket connection, ClientHandshake handshake) {
        LOGGER.debug("connection opened from {}", connection.getRemoteSocketAddress());
    }

    @Override
    public void onClose(WebSocket connection, int code, String reason, boolean remote) {
        authenticated.remove(connection);
        MessageRouter current = router;
        if (current != null && authenticated.isEmpty()) {
            current.onDisconnect();
        }
    }

    @Override
    public void onMessage(WebSocket connection, String message) {
        JsonObject json;
        try {
            json = JsonParser.parseString(message).getAsJsonObject();
        } catch (RuntimeException e) {
            send(connection, error(null, "invalid JSON"));
            return;
        }
        String type = json.has("type") ? json.get("type").getAsString() : "";
        if (!authenticated.contains(connection)) {
            if (!"hello".equals(type) || !tokenMatches(json)) {
                connection.close(1008, "unauthorized");
                return;
            }
            authenticated.add(connection);
            JsonObject ack = new JsonObject();
            ack.addProperty("type", "helloAck");
            ack.addProperty("mod", "mcp-for-minecraft");
            ack.addProperty("mc", SharedConstants.getCurrentVersion().name());
            ack.addProperty("port", DEFAULT_PORT);
            send(connection, ack);
            return;
        }
        MessageRouter current = router;
        if (current == null) {
            send(connection, error(null, "mod is not ready"));
            return;
        }
        try {
            current.handle(connection, json);
        } catch (RuntimeException e) {
            LOGGER.error("failed to handle '{}'", type, e);
            send(connection, error(json.has("requestId") ? json.get("requestId").getAsString() : null,
                    "internal error: " + e.getMessage()));
        }
    }

    private boolean tokenMatches(JsonObject hello) {
        if (!hello.has("token")) {
            return false;
        }
        byte[] expected = token.getBytes(StandardCharsets.UTF_8);
        byte[] actual = hello.get("token").getAsString().getBytes(StandardCharsets.UTF_8);
        return MessageDigest.isEqual(expected, actual);
    }

    @Override
    public void onError(WebSocket connection, Exception exception) {
        LOGGER.error("websocket error", exception);
    }

    public void send(WebSocket connection, JsonObject message) {
        if (connection != null && connection.isOpen()) {
            connection.send(message.toString());
        }
    }

    public void broadcast(JsonObject message) {
        String text = message.toString();
        for (WebSocket connection : authenticated) {
            if (connection.isOpen()) {
                connection.send(text);
            }
        }
    }

    public static JsonObject error(String requestId, String message) {
        JsonObject error = new JsonObject();
        error.addProperty("type", "error");
        if (requestId != null) {
            error.addProperty("requestId", requestId);
        }
        error.addProperty("message", message);
        return error;
    }
}
