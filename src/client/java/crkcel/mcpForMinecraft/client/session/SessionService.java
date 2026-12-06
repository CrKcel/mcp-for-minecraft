package crkcel.mcpForMinecraft.client.session;

import com.google.gson.JsonArray;
import crkcel.mcpForMinecraft.client.survival.JsonArgs;
import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.net.McpWebSocketServer;
import crkcel.mcpForMinecraft.client.net.Responses;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.screens.ConnectScreen;
import net.minecraft.client.gui.screens.Screen;
import net.minecraft.client.multiplayer.ServerData;
import net.minecraft.client.multiplayer.resolver.ServerAddress;
import net.minecraft.core.HolderLookup;
import net.minecraft.core.registries.Registries;
import net.minecraft.resources.ResourceKey;
import net.minecraft.util.FileUtil;
import net.minecraft.world.Difficulty;
import net.minecraft.world.level.GameType;
import net.minecraft.world.level.LevelSettings;
import net.minecraft.world.level.WorldDataConfiguration;
import net.minecraft.world.level.levelgen.WorldOptions;
import net.minecraft.world.level.levelgen.WorldDimensions;
import net.minecraft.world.level.levelgen.presets.WorldPreset;
import net.minecraft.world.level.levelgen.presets.WorldPresets;
import net.minecraft.world.level.storage.LevelStorageException;
import net.minecraft.world.level.storage.LevelStorageSource;
import net.minecraft.world.level.storage.LevelSummary;
import org.java_websocket.WebSocket;

import java.io.IOException;
import java.util.Comparator;
import java.util.OptionalLong;
import java.util.function.Function;

/**
 * World-session toolkit driven from the MCP bridge. Unlike the other services it
 * works while no world is loaded (title screen): it lists saves, creates new
 * worlds from the vanilla presets, opens existing saves and connects to
 * multiplayer servers. leaveWorld is the in-world counterpart that saves and
 * quits to the title screen so the bridge can switch between worlds itself.
 * Create/open/connect merely start the vanilla async flows; the MCP server
 * polls playerState until the world is actually loaded.
 */
public final class SessionService {
    private final Minecraft mc;
    private final McpWebSocketServer ws;

    public SessionService(Minecraft mc, McpWebSocketServer ws) {
        this.mc = mc;
        this.ws = ws;
    }

    public void handle(WebSocket connection, JsonObject message) {
        String requestId = string(message, "requestId");
        String op = string(message, "op");
        mc.execute(() -> run(connection, requestId, op, message));
    }

    private void run(WebSocket connection, String requestId, String op, JsonObject message) {
        if (op == null || op.isBlank()) {
            ws.send(connection, Responses.error(requestId, "invalid_session_op", "missing 'op'"));
            return;
        }
        try {
            switch (op) {
                case "listSaves" -> listSaves(connection, requestId);
                case "createWorld" -> createWorld(connection, requestId, message);
                case "openSave" -> openSave(connection, requestId, message);
                case "connectServer" -> connectServer(connection, requestId, message);
                case "leaveWorld" -> leaveWorld(connection, requestId);
                default -> ws.send(connection, Responses.error(
                        requestId, "unknown_session_op", "unknown op '" + op + "'"));
            }
        } catch (IllegalArgumentException e) {
            ws.send(connection, Responses.error(requestId, "invalid_session_args", e.getMessage()));
        } catch (RuntimeException e) {
            ws.send(connection, Responses.error(
                    requestId, "session_failed",
                    e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()));
        }
    }

    /** Reading the save list is harmless in any state, so it works in-world too. */
    private void listSaves(WebSocket connection, String requestId) {
        LevelStorageSource source = mc.getLevelSource();
        LevelStorageSource.LevelCandidates candidates;
        try {
            candidates = source.findLevelCandidates();
        } catch (LevelStorageException e) {
            ws.send(connection, Responses.error(
                    requestId, "saves_unreadable", e.getMessage()));
            return;
        }
        source.loadLevelSummaries(candidates)
                .thenAccept(summaries -> mc.execute(() -> {
                    summaries.sort(Comparator.comparingLong(LevelSummary::getLastPlayed).reversed());
                    JsonObject result = ack(requestId, "listSaves");
                    JsonArray saves = new JsonArray();
                    for (LevelSummary summary : summaries) {
                        saves.add(describe(summary));
                    }
                    result.add("saves", saves);
                    result.addProperty("count", saves.size());
                    ws.send(connection, result);
                }))
                .exceptionally(e -> {
                    mc.execute(() -> ws.send(connection, Responses.error(
                            requestId, "saves_unreadable",
                            e.getMessage() == null ? String.valueOf(e.getCause()) : e.getMessage())));
                    return null;
                });
    }

    private static JsonObject describe(LevelSummary summary) {
        JsonObject entry = new JsonObject();
        entry.addProperty("levelId", summary.getLevelId());
        entry.addProperty("name", summary.getLevelName());
        entry.addProperty("gameMode", summary.getGameMode().getName());
        entry.addProperty("hardcore", summary.isHardcore());
        entry.addProperty("commands", summary.hasCommands());
        entry.addProperty("version", summary.levelVersion().minecraftVersionName());
        entry.addProperty("lastPlayed", summary.getLastPlayed());
        entry.addProperty("locked", summary.isLocked());
        entry.addProperty("disabled", summary.isDisabled());
        entry.addProperty("conversionRequired", summary.requiresManualConversion());
        entry.addProperty("experimental", summary.isExperimental());
        entry.addProperty("compatible", summary.isCompatible());
        return entry;
    }

    private void createWorld(WebSocket connection, String requestId, JsonObject message) {
        if (rejectInWorld(connection, requestId)) {
            return;
        }
        String name = string(message, "name");
        if (name == null || name.isBlank()) {
            throw new IllegalArgumentException("missing 'name'");
        }
        name = name.trim();
        if (name.length() > 32) {
            name = name.substring(0, 32);
        }
        boolean hardcore = JsonArgs.flag(message, "hardcore", false);
        GameType gameType = hardcore ? GameType.SURVIVAL : gameType(message);
        Difficulty difficulty = hardcore ? Difficulty.HARD : difficulty(message);
        boolean allowCommands = JsonArgs.flag(message, "allowCommands", true);
        WorldOptions options = new WorldOptions(
                seed(message),
                JsonArgs.flag(message, "generateStructures", true),
                JsonArgs.flag(message, "bonusChest", false));
        ResourceKey<WorldPreset> preset = preset(message);
        LevelSettings settings = new LevelSettings(
                name,
                gameType,
                new LevelSettings.DifficultySettings(difficulty, hardcore, false),
                allowCommands,
                WorldDataConfiguration.DEFAULT);
        Function<HolderLookup.Provider, WorldDimensions> dimensions = registries -> registries
                .lookupOrThrow(Registries.WORLD_PRESET)
                .getOrThrow(preset)
                .value()
                .createWorldDimensions();
        String levelId;
        try {
            levelId = FileUtil.findAvailableName(mc.getLevelSource().getBaseDir(), FileUtil.sanitizeName(name), "");
        } catch (IOException e) {
            throw new IllegalStateException("could not reserve a save directory: " + e.getMessage());
        }
        mc.createWorldOpenFlows().createFreshLevel(levelId, settings, options, dimensions, requireScreen());
        JsonObject result = ack(requestId, "createWorld");
        result.addProperty("levelId", levelId);
        result.addProperty("name", name);
        ws.send(connection, result);
    }

    private void openSave(WebSocket connection, String requestId, JsonObject message) {
        if (rejectInWorld(connection, requestId)) {
            return;
        }
        String levelId = string(message, "levelId");
        if (levelId == null || levelId.isBlank()) {
            throw new IllegalArgumentException("missing 'levelId'");
        }
        if (!mc.getLevelSource().levelExists(levelId)) {
            ws.send(connection, Responses.error(
                    requestId, "unknown_save", "no save named '" + levelId + "' (see listSaves)"));
            return;
        }
        mc.createWorldOpenFlows().openWorld(levelId, () -> { });
        JsonObject result = ack(requestId, "openSave");
        result.addProperty("levelId", levelId);
        ws.send(connection, result);
    }

    private void connectServer(WebSocket connection, String requestId, JsonObject message) {
        if (rejectInWorld(connection, requestId)) {
            return;
        }
        String address = string(message, "address");
        if (address == null || address.isBlank()) {
            throw new IllegalArgumentException("missing 'address'");
        }
        address = address.trim();
        if (!ServerAddress.isValidAddress(address)) {
            throw new IllegalArgumentException("invalid server address: " + address);
        }
        String name = string(message, "name");
        ServerData data = new ServerData(name == null || name.isBlank() ? address : name, address, ServerData.Type.OTHER);
        ConnectScreen.startConnecting(requireScreen(), mc, ServerAddress.parseString(address), data, false, null);
        JsonObject result = ack(requestId, "connectServer");
        result.addProperty("address", address);
        ws.send(connection, result);
    }

    private void leaveWorld(WebSocket connection, String requestId) {
        if (mc.level == null) {
            ws.send(connection, Responses.error(requestId, "no_world", "no world is loaded"));
            return;
        }
        mc.disconnectWithSavingScreen();
        ws.send(connection, ack(requestId, "leaveWorld"));
    }

    /** @return true when a world is loaded and the op was rejected with an error. */
    private boolean rejectInWorld(WebSocket connection, String requestId) {
        if (mc.level == null) {
            return false;
        }
        ws.send(connection, Responses.error(
                requestId, "in_world",
                "a world is already loaded; call the session op leaveWorld first"));
        return true;
    }

    private Screen requireScreen() {
        Screen screen = mc.gui.screen();
        if (screen == null) {
            throw new IllegalStateException("no screen is available");
        }
        return screen;
    }

    private static GameType gameType(JsonObject message) {
        String raw = string(message, "gameType");
        if (raw == null || raw.isBlank() || "creative".equals(raw)) {
            return GameType.CREATIVE;
        }
        return switch (raw) {
            case "survival" -> GameType.SURVIVAL;
            case "adventure" -> GameType.ADVENTURE;
            case "spectator" -> GameType.SPECTATOR;
            default -> throw new IllegalArgumentException(
                    "gameType must be survival, creative, adventure or spectator");
        };
    }

    private static Difficulty difficulty(JsonObject message) {
        String raw = string(message, "difficulty");
        if (raw == null || raw.isBlank() || "normal".equals(raw)) {
            return Difficulty.NORMAL;
        }
        return switch (raw) {
            case "peaceful" -> Difficulty.PEACEFUL;
            case "easy" -> Difficulty.EASY;
            case "hard" -> Difficulty.HARD;
            default -> throw new IllegalArgumentException(
                    "difficulty must be peaceful, easy, normal or hard");
        };
    }

    private static ResourceKey<WorldPreset> preset(JsonObject message) {
        String raw = string(message, "worldType");
        if (raw == null || raw.isBlank() || "normal".equals(raw)) {
            return WorldPresets.NORMAL;
        }
        return switch (raw) {
            case "flat" -> WorldPresets.FLAT;
            case "large_biomes", "largeBiomes" -> WorldPresets.LARGE_BIOMES;
            case "amplified" -> WorldPresets.AMPLIFIED;
            default -> throw new IllegalArgumentException(
                    "worldType must be normal, flat, large_biomes or amplified");
        };
    }

    private static long seed(JsonObject message) {
        String raw = string(message, "seed");
        if (raw == null || raw.isBlank()) {
            return WorldOptions.randomSeed();
        }
        OptionalLong seed = WorldOptions.parseSeed(raw);
        return seed.isPresent() ? seed.getAsLong() : WorldOptions.randomSeed();
    }

    private JsonObject ack(String requestId, String op) {
        JsonObject result = new JsonObject();
        result.addProperty("type", "sessionResult");
        if (requestId != null) {
            result.addProperty("requestId", requestId);
        }
        result.addProperty("op", op);
        result.addProperty("accepted", true);
        return result;
    }


    private static String string(JsonObject message, String key) {
        if (!message.has(key) || message.get(key).isJsonNull()) {
            return null;
        }
        try {
            return message.get(key).getAsString();
        } catch (RuntimeException e) {
            return null;
        }
    }
}
