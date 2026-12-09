package crkcel.mcpForMinecraft.client.net;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import crkcel.mcpForMinecraft.client.util.PauseSuppression;
import net.minecraft.SharedConstants;
import org.java_websocket.WebSocket;
import org.java_websocket.handshake.ClientHandshake;
import org.java_websocket.server.WebSocketServer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.net.InetSocketAddress;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

public final class McpWebSocketServer extends WebSocketServer {
    public static final int DEFAULT_PORT = 25585;
    public static final int PROTOCOL = 19;
    private static final Logger LOGGER = LoggerFactory.getLogger("mcp-for-minecraft/ws");

    private final Set<WebSocket> authenticated = ConcurrentHashMap.newKeySet();
    private volatile MessageRouter router;

    public McpWebSocketServer() {
        super(new InetSocketAddress("127.0.0.1", DEFAULT_PORT));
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
        if (current == null) {
            return;
        }
        current.onConnectionClosed(connection);
        if (authenticated.isEmpty()) {
            PauseSuppression.setActive(false);
            current.onBridgeDisconnect();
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
        String type = jsonString(json, "type");
        if (!authenticated.contains(connection)) {
            if (!"hello".equals(type)) {
                connection.close(1008, "expected hello");
                return;
            }
            authenticated.add(connection);
            PauseSuppression.setActive(true);
            JsonObject ack = new JsonObject();
            ack.addProperty("type", "helloAck");
            ack.addProperty("protocol", PROTOCOL);
            ack.addProperty("mod", "mcp-for-minecraft");
            ack.addProperty("mc", SharedConstants.getCurrentVersion().name());
            ack.addProperty("port", DEFAULT_PORT);
            ack.add("capabilities", capabilities());
            send(connection, ack);
            MessageRouter current = router;
            if (current != null) {
                current.onBridgeConnected(connection);
            }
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
            send(connection, error(jsonString(json, "requestId"),
                    "internal error: " + e.getMessage()));
        }
    }

    @Override
    public void onError(WebSocket connection, Exception exception) {
        LOGGER.error("websocket error", exception);
    }

    private static JsonObject capabilities() {
        JsonObject capabilities = new JsonObject();
        capabilities.addProperty("dataOps", true);
        capabilities.addProperty("entityOps", true);
        capabilities.addProperty("entityRemove", true);
        capabilities.addProperty("multiView", true);
        capabilities.addProperty("terrainQuery", true);
        capabilities.addProperty("spaceQuery", true);
        capabilities.addProperty("survival", true);
        capabilities.addProperty("session", true);
        capabilities.addProperty("events", true);
        capabilities.addProperty("chat", true);
        return capabilities;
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
        return Responses.error(requestId, message);
    }

    /** Reads a string field defensively; a non-primitive value must not throw out of message handling. */
    private static String jsonString(JsonObject json, String key) {
        if (!json.has(key)) {
            return null;
        }
        try {
            return json.get(key).getAsString();
        } catch (RuntimeException e) {
            return null;
        }
    }

    public static JsonObject error(String requestId, String code, String message) {
        return Responses.error(requestId, code, message);
    }
}
