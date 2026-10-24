package crkcel.mcpForMinecraft.client.commands;

import com.google.gson.JsonArray;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import com.mojang.brigadier.ParseResults;
import com.mojang.brigadier.context.ContextChain;
import com.mojang.brigadier.exceptions.CommandSyntaxException;
import crkcel.mcpForMinecraft.client.net.McpWebSocketServer;
import crkcel.mcpForMinecraft.client.util.GamePauseGuard;
import net.fabricmc.fabric.api.client.message.v1.ClientReceiveMessageEvents;
import net.minecraft.ChatFormatting;
import net.minecraft.client.Minecraft;
import net.minecraft.client.multiplayer.ClientPacketListener;
import net.minecraft.client.server.IntegratedServer;
import net.minecraft.commands.CommandResultCallback;
import net.minecraft.commands.CommandSource;
import net.minecraft.commands.CommandSourceStack;
import net.minecraft.commands.Commands;
import net.minecraft.commands.execution.ExecutionContext;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.ComponentUtils;
import net.minecraft.network.chat.MutableComponent;
import net.minecraft.server.level.ServerPlayer;
import org.java_websocket.WebSocket;

import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Executes commands for the MCP tools. Singleplayer commands run on the integrated server as the
 * player and report captured feedback plus the result code. Remote servers only receive the command,
 * so feedback is collected best-effort from system chat for a short window.
 */
public final class CommandService {
    private static final int DEFAULT_WAIT_TICKS = 10;
    private static final int MAX_WAIT_TICKS = 200;
    private static final int SERVER_TIMEOUT_TICKS = 200;
    private static final int MAX_COMMAND_LENGTH = 32_500;
    private static final int MAX_MESSAGES = 100;
    private static final int MAX_MESSAGE_CHARS = 1_000;
    private static final int MAX_TOTAL_MESSAGE_CHARS = 20_000;

    private final Minecraft mc;
    private final McpWebSocketServer ws;
    private final GamePauseGuard pauseGuard;
    private final Set<ClientCapture> captures = ConcurrentHashMap.newKeySet();
    private final Set<ServerCall> serverCalls = ConcurrentHashMap.newKeySet();
    private long ticks;

    public CommandService(Minecraft mc, McpWebSocketServer ws, GamePauseGuard pauseGuard) {
        this.mc = mc;
        this.ws = ws;
        this.pauseGuard = pauseGuard;
        ClientReceiveMessageEvents.GAME.register((message, _) -> onGameMessage(message));
        ClientReceiveMessageEvents.ALLOW_GAME.register(this::allowGameMessage);
    }

    public void handle(WebSocket connection, JsonObject message) {
        String requestId = requestId(message);
        String command;
        try {
            command = message.has("command") && !message.get("command").isJsonNull()
                    ? message.get("command").getAsString().trim()
                    : "";
        } catch (RuntimeException e) {
            ws.send(connection, McpWebSocketServer.error(requestId, "invalid_command", "'command' must be a string"));
            return;
        }
        if (command.startsWith("/")) {
            command = command.substring(1).trim();
        }
        if (command.isEmpty()) {
            ws.send(connection, McpWebSocketServer.error(requestId, "invalid_command", "command is empty"));
            return;
        }
        if (command.indexOf('\n') >= 0 || command.indexOf('\r') >= 0) {
            ws.send(connection, McpWebSocketServer.error(requestId, "invalid_command", "command must be a single line"));
            return;
        }
        if (command.length() > MAX_COMMAND_LENGTH) {
            ws.send(connection, McpWebSocketServer.error(requestId, "invalid_command",
                    "command is longer than " + MAX_COMMAND_LENGTH + " characters"));
            return;
        }
        int waitTicks = DEFAULT_WAIT_TICKS;
        if (message.has("waitTicks")) {
            try {
                waitTicks = Math.clamp(message.get("waitTicks").getAsInt(), 1, MAX_WAIT_TICKS);
            } catch (RuntimeException ignored) {
                // keep the default
            }
        }
        String finalCommand = command;
        int finalWaitTicks = waitTicks;
        mc.execute(() -> start(connection, requestId, finalCommand, finalWaitTicks));
    }

    private void start(WebSocket connection, String requestId, String command, int waitTicks) {
        if (mc.player == null || mc.level == null) {
            ws.send(connection, McpWebSocketServer.error(requestId, "no_world", "no world is loaded"));
            return;
        }
        IntegratedServer integrated = mc.getSingleplayerServer();
        ServerPlayer serverPlayer = integrated == null
                ? null
                : integrated.getPlayerList().getPlayer(mc.player.getUUID());
        if (integrated != null && serverPlayer != null) {
            startServerCommand(connection, requestId, command, integrated, serverPlayer);
            return;
        }
        startClientCommand(connection, requestId, command, waitTicks);
    }

    private void startServerCommand(
            WebSocket connection,
            String requestId,
            String command,
            IntegratedServer integrated,
            ServerPlayer player) {
        ServerCall call = new ServerCall(connection, requestId, command, ticks + SERVER_TIMEOUT_TICKS);
        call.paused = mc.isPaused();
        call.windowActive = mc.isWindowActive();
        call.serverPaused = integrated.isPaused();
        if (call.paused || call.serverPaused) {
            pauseGuard.acquire();
            call.pauseHeld = true;
        }
        serverCalls.add(call);
        try {
            integrated.execute(() -> runServerCommand(call, integrated, player));
        } catch (RuntimeException e) {
            finishServerCall(call, McpWebSocketServer.error(
                    requestId, "command_failed", "could not schedule the command: " + describe(e)));
        }
    }

    private void runServerCommand(ServerCall call, IntegratedServer server, ServerPlayer player) {
        JsonObject result;
        try {
            result = executeAsPlayer(call, server, player);
        } catch (RuntimeException e) {
            result = McpWebSocketServer.error(call.requestId, "command_failed", describe(e));
        }
        finishServerCall(call, result);
    }

    private JsonObject executeAsPlayer(ServerCall call, IntegratedServer server, ServerPlayer player) {
        MessageBuffer messages = new MessageBuffer();
        CommandSource capturing = new CommandSource() {
            @Override
            public void sendSystemMessage(Component message) {
                messages.add(message.getString());
            }

            @Override
            public boolean acceptsSuccess() {
                return true;
            }

            @Override
            public boolean acceptsFailure() {
                return true;
            }

            @Override
            public boolean shouldInformAdmins() {
                return false;
            }
        };
        ResultCapture capture = new ResultCapture();
        CommandSourceStack source = player.createCommandSourceStack()
                .withSource(capturing)
                .withCallback(capture);
        Commands commands = server.getCommands();
        boolean failed = false;
        String failure = null;
        try {
            ParseResults<CommandSourceStack> parsed = commands.getDispatcher().parse(call.command, source);
            Commands.validateParseResults(parsed);
            ContextChain<CommandSourceStack> chain = ContextChain
                    .tryFlatten(parsed.getContext().build(call.command))
                    .orElseThrow(() -> {
                        CommandSyntaxException error = Commands.getParseException(parsed);
                        if (error != null) {
                            return error;
                        }
                        throw new IllegalStateException("command could not be parsed");
                    });
            Commands.executeCommandInContext(source, context -> ExecutionContext.queueInitialCommandExecution(
                    context, call.command, chain, source, capture));
        } catch (CommandSyntaxException e) {
            failed = true;
            Component message = ComponentUtils.fromMessage(e.getRawMessage());
            failure = message.getString();
            source.sendFailure(message);
            sendContext(source, e);
        } catch (RuntimeException e) {
            failed = true;
            Component message = Component.translatable("command.failed",
                    Component.literal(e.getMessage() == null ? e.getClass().getName() : e.getMessage()));
            failure = message.getString();
            source.sendFailure(message);
        }

        JsonObject result = new JsonObject();
        result.addProperty("type", "commandResult");
        if (call.requestId != null) {
            result.addProperty("requestId", call.requestId);
        }
        result.addProperty("command", call.command);
        result.addProperty("source", "server");
        result.addProperty("success", !failed && capture.success);
        if (capture.called) {
            result.addProperty("result", capture.result);
        } else {
            result.add("result", JsonNull.INSTANCE);
        }
        result.add("messages", toJson(messages.snapshot()));
        result.addProperty("paused", call.paused);
        result.addProperty("serverPaused", call.serverPaused);
        result.addProperty("windowActive", call.windowActive);
        if (failed) {
            result.addProperty("error", failure);
        }
        return result;
    }

    private static void sendContext(CommandSourceStack source, CommandSyntaxException error) {
        String input = error.getInput();
        int cursor = error.getCursor();
        if (input == null || cursor < 0) {
            return;
        }
        int position = Math.min(input.length(), cursor);
        MutableComponent context = Component.empty().withStyle(ChatFormatting.GRAY);
        if (position > 10) {
            context.append("...");
        }
        context.append(input.substring(Math.max(0, position - 10), position));
        if (position < input.length()) {
            context.append(Component.literal(input.substring(position))
                    .withStyle(ChatFormatting.RED, ChatFormatting.UNDERLINE));
        }
        context.append(Component.translatable("command.context.here")
                .withStyle(ChatFormatting.RED, ChatFormatting.ITALIC));
        source.sendFailure(context);
    }

    private void startClientCommand(WebSocket connection, String requestId, String command, int waitTicks) {
        ClientPacketListener listener = mc.getConnection();
        if (listener == null) {
            ws.send(connection, McpWebSocketServer.error(requestId, "not_connected", "not connected to a server"));
            return;
        }
        ClientCapture capture = new ClientCapture(connection, requestId, command, ticks + waitTicks, waitTicks);
        captures.add(capture);
        try {
            listener.sendCommand(command);
        } catch (RuntimeException e) {
            captures.remove(capture);
            ws.send(connection, McpWebSocketServer.error(
                    requestId, "command_failed", "could not send the command: " + describe(e)));
        }
    }

    private void onGameMessage(Component message) {
        if (captures.isEmpty()) {
            return;
        }
        String text = message.getString();
        if (text.isBlank()) {
            return;
        }
        for (ClientCapture capture : captures) {
            capture.messages.add(text);
        }
    }

    /** Hides remote command feedback from chat while a capture window is active. */
    private boolean allowGameMessage(Component message, boolean overlay) {
        if (overlay || captures.isEmpty()) {
            return true;
        }
        String text = message.getString();
        if (text.isBlank()) {
            return true;
        }
        for (ClientCapture capture : captures) {
            capture.messages.add(text);
        }
        return false;
    }

    public void tick() {
        ticks++;
        for (ClientCapture capture : captures) {
            if (ticks >= capture.deadlineTick) {
                finishClientCapture(capture);
            }
        }
        for (ServerCall call : serverCalls) {
            if (ticks >= call.deadlineTick) {
                finishServerCall(call, McpWebSocketServer.error(call.requestId, "command_timeout",
                        "the integrated server did not run the command in time; unpause or focus the game and retry"));
            }
        }
    }

    private void finishClientCapture(ClientCapture capture) {
        if (!capture.done.compareAndSet(false, true)) {
            return;
        }
        captures.remove(capture);
        JsonObject result = new JsonObject();
        result.addProperty("type", "commandResult");
        if (capture.requestId != null) {
            result.addProperty("requestId", capture.requestId);
        }
        result.addProperty("command", capture.command);
        result.addProperty("source", "client");
        result.add("success", JsonNull.INSTANCE);
        result.add("result", JsonNull.INSTANCE);
        result.add("messages", toJson(capture.messages.snapshot()));
        result.addProperty("waitedTicks", capture.waitTicks);
        result.addProperty("note",
                "Sent to the server. System-chat feedback was hidden and collected for " + capture.waitTicks
                        + " ticks; it can include unrelated messages and does not expose a result code.");
        ws.send(capture.connection, result);
    }

    private void finishServerCall(ServerCall call, JsonObject payload) {
        if (!call.done.compareAndSet(false, true)) {
            return;
        }
        serverCalls.remove(call);
        if (call.pauseHeld) {
            mc.execute(pauseGuard::release);
        }
        ws.send(call.connection, payload);
    }

    public void onBridgeDisconnect() {
        for (ServerCall call : serverCalls) {
            if (call.done.compareAndSet(false, true) && call.pauseHeld) {
                mc.execute(pauseGuard::release);
            }
        }
        serverCalls.clear();
        for (ClientCapture capture : captures) {
            capture.done.set(true);
        }
        captures.clear();
    }

    public void onGameDisconnect() {
        for (ClientCapture capture : captures) {
            if (capture.done.compareAndSet(false, true)) {
                ws.send(capture.connection, McpWebSocketServer.error(
                        capture.requestId, "left_world", "left the world before command feedback arrived"));
            }
        }
        captures.clear();
        for (ServerCall call : serverCalls) {
            if (call.done.compareAndSet(false, true)) {
                ws.send(call.connection, McpWebSocketServer.error(
                        call.requestId, "left_world", "left the world before the command finished"));
                if (call.pauseHeld) {
                    pauseGuard.release();
                }
            }
        }
        serverCalls.clear();
    }

    private static String requestId(JsonObject message) {
        return message.has("requestId") ? message.get("requestId").getAsString() : null;
    }

    private static JsonArray toJson(List<String> messages) {
        JsonArray array = new JsonArray();
        messages.forEach(array::add);
        return array;
    }

    private static String describe(Throwable error) {
        return error.getMessage() == null ? error.getClass().getName() : error.getMessage();
    }

    private static final class ResultCapture implements CommandResultCallback {
        private boolean called;
        private boolean success;
        private int result;

        @Override
        public void onResult(boolean success, int result) {
            this.called = true;
            this.success = success;
            this.result = result;
        }
    }

    private static final class MessageBuffer {
        private final List<String> messages = new ArrayList<>();
        private int chars;

        synchronized void add(String text) {
            if (text == null || text.isBlank() || messages.size() >= MAX_MESSAGES
                    || chars >= MAX_TOTAL_MESSAGE_CHARS) {
                return;
            }
            String value = text.length() > MAX_MESSAGE_CHARS
                    ? text.substring(0, MAX_MESSAGE_CHARS) + "..."
                    : text;
            int remaining = MAX_TOTAL_MESSAGE_CHARS - chars;
            if (value.length() > remaining) {
                value = value.substring(0, remaining) + "...";
            }
            chars += value.length();
            messages.add(value);
        }

        synchronized List<String> snapshot() {
            return List.copyOf(messages);
        }
    }

    private static final class ClientCapture {
        private final WebSocket connection;
        private final String requestId;
        private final String command;
        private final long deadlineTick;
        private final int waitTicks;
        private final MessageBuffer messages = new MessageBuffer();
        private final AtomicBoolean done = new AtomicBoolean();

        private ClientCapture(
                WebSocket connection,
                String requestId,
                String command,
                long deadlineTick,
                int waitTicks) {
            this.connection = connection;
            this.requestId = requestId;
            this.command = command;
            this.deadlineTick = deadlineTick;
            this.waitTicks = waitTicks;
        }
    }

    private static final class ServerCall {
        private final WebSocket connection;
        private final String requestId;
        private final String command;
        private final long deadlineTick;
        private final AtomicBoolean done = new AtomicBoolean();
        // Written on the client thread in startServerCommand, read on the server
        // thread in runServerCommand/finishServerCall: without volatile the server
        // thread may see stale values and skip the pause-guard release.
        private volatile boolean pauseHeld;
        private volatile boolean paused;
        private volatile boolean serverPaused;
        private volatile boolean windowActive;

        private ServerCall(WebSocket connection, String requestId, String command, long deadlineTick) {
            this.connection = connection;
            this.requestId = requestId;
            this.command = command;
            this.deadlineTick = deadlineTick;
        }
    }
}
