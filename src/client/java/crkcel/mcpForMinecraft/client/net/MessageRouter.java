package crkcel.mcpForMinecraft.client.net;

import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.camera.ScreenshotService;
import crkcel.mcpForMinecraft.client.chat.ChatService;
import crkcel.mcpForMinecraft.client.commands.CommandService;
import crkcel.mcpForMinecraft.client.events.EventService;
import crkcel.mcpForMinecraft.client.jobs.JobExecutor;
import crkcel.mcpForMinecraft.client.jobs.JobIngestion;
import crkcel.mcpForMinecraft.client.jobs.JobProtocol;
import crkcel.mcpForMinecraft.client.palette.PaletteService;
import crkcel.mcpForMinecraft.client.session.SessionService;
import crkcel.mcpForMinecraft.client.survival.SurvivalService;
import crkcel.mcpForMinecraft.client.util.GamePauseGuard;
import crkcel.mcpForMinecraft.client.world.WorldQueryService;
import net.minecraft.client.Minecraft;
import org.java_websocket.WebSocket;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.concurrent.TimeUnit;

/**
 * Message dispatcher. Routes each bridge message to its service; the job
 * ingestion pipeline lives in {@link JobIngestion}, the job event serialization
 * in {@link JobProtocol} and the status read-models in {@link StatusResponder}.
 */
public final class MessageRouter {
    private static final Logger LOGGER = LoggerFactory.getLogger("mcp-for-minecraft/router");

    private final Minecraft mc;
    private final McpWebSocketServer server;
    private final PaletteService palette;
    private final ScreenshotService screenshots;
    private final JobProtocol jobProtocol;
    private final JobExecutor executor;
    private final JobIngestion ingestion;
    private final StatusResponder status;
    private final WorldQueryService worldQuery;
    private final CommandService commands;
    private final SurvivalService survival;
    private final SessionService session;
    private final EventService events;
    private final ChatService chat;
    private final ClientSyncService clientSync;

    public MessageRouter(
            Minecraft mc,
            McpWebSocketServer server,
            PaletteService palette,
            ScreenshotService screenshots,
            GamePauseGuard pauseGuard) {
        this.mc = mc;
        this.server = server;
        this.palette = palette;
        this.screenshots = screenshots;
        this.jobProtocol = new JobProtocol(server);
        this.executor = new JobExecutor(mc, pauseGuard, jobProtocol);
        this.ingestion = new JobIngestion(mc, server, executor, pauseGuard);
        this.status = new StatusResponder(mc, server, executor, pauseGuard);
        this.worldQuery = new WorldQueryService(mc, server, executor);
        this.commands = new CommandService(mc, server, pauseGuard);
        this.survival = new SurvivalService(mc, server, pauseGuard);
        this.session = new SessionService(mc, server);
        this.events = new EventService(mc, server);
        this.chat = new ChatService(mc, server);
        this.clientSync = new ClientSyncService(mc, server, pauseGuard);
    }

    /** Explicit service initialization (global Fabric event registrations). Called once from the client init. */
    public void init() {
        commands.init();
        events.init();
    }

    public void tick() {
        executor.tick();
        screenshots.tick();
        clientSync.tick();
        commands.tick();
        survival.tick();
        ingestion.tick();
        events.tick();
    }

    /** The MCP bridge disconnected: stop work, keep undo/recent history. */
    public void onBridgeDisconnect() {
        mc.execute(() -> {
            ingestion.clearAllPending();
            executor.abortForBridge();
            screenshots.abort();
            clientSync.abort();
            commands.onBridgeDisconnect();
            survival.onBridgeDisconnect();
            events.onBridgeDisconnect();
            screenshots.resetFreecam();
        });
    }

    /** One bridge connection closed while others (if any) stay open. */
    public void onConnectionClosed(WebSocket connection) {
        events.onConnectionClosed(connection);
    }

    /** The game left the world or the client is stopping: full reset. */
    public void onGameDisconnect() {
        mc.execute(() -> {
            ingestion.clearAllPending();
            executor.resetAll();
            screenshots.abort();
            clientSync.abort();
            commands.onGameDisconnect();
            survival.onGameDisconnect();
            events.onGameDisconnect();
            screenshots.resetFreecam();
        });
    }

    public void handle(WebSocket connection, JsonObject message) {
        String type = message.get("type").getAsString();
        switch (type) {
            case "playerState", "status" -> status.playerState(connection, Responses.requestId(message));
            case "buildJob" -> ingestion.onBuildChunk(connection, message);
            case "exportJob" -> ingestion.onExportChunk(connection, message);
            case "cancelJob" -> {
                String requestId = Responses.requestId(message);
                String jobId = message.has("jobId") && !message.get("jobId").isJsonNull()
                        ? message.get("jobId").getAsString()
                        : null;
                ingestion.clearPending(jobId);
                mc.execute(() -> {
                    boolean ok = executor.cancel(jobId);
                    JsonObject result = new JsonObject();
                    result.addProperty("type", "cancelResult");
                    if (requestId != null) {
                        result.addProperty("requestId", requestId);
                    }
                    result.addProperty("ok", ok);
                    server.send(connection, result);
                });
            }
            case "undo" -> mc.execute(() -> {
                String requestId = Responses.requestId(message);
                JobExecutor.UndoStart start = executor.undo(requestId);
                if (!start.ok()) {
                    server.send(connection, Responses.error(requestId, start.reason()));
                }
            });
            case "paletteQuery" -> paletteQuery(connection, Responses.requestId(message));
            case "clientSync" -> clientSync.handle(connection, Responses.requestId(message), message);
            case "screenshot" -> screenshots.request(connection, Responses.requestId(message), message);
            case "worldQuery" -> worldQuery.handle(connection, message);
            case "command" -> commands.handle(connection, message);
            case "survival" -> survival.handle(connection, message);
            case "session" -> session.handle(connection, message);
            case "events" -> events.handle(connection, message);
            case "chat" -> chat.handle(connection, message);
            case "jobHistory" -> status.jobHistory(connection, message);
            case "ping" -> {
                JsonObject pong = new JsonObject();
                pong.addProperty("type", "pong");
                server.send(connection, pong);
            }
            default -> server.send(connection, Responses.error(
                    Responses.requestId(message), "unknown message type: " + type));
        }
    }

    private void paletteQuery(WebSocket connection, String requestId) {
        try {
            JsonObject paletteData = palette.get(60, TimeUnit.SECONDS);
            JsonObject result = new JsonObject();
            result.addProperty("type", "paletteResult");
            if (requestId != null) {
                result.addProperty("requestId", requestId);
            }
            result.add("palette", paletteData);
            server.send(connection, result);
        } catch (Exception e) {
            LOGGER.warn("palette query failed", e);
            JsonObject error = new JsonObject();
            error.addProperty("type", "paletteError");
            if (requestId != null) {
                error.addProperty("requestId", requestId);
            }
            error.addProperty("message", e.getMessage());
            server.send(connection, error);
        }
    }
}
