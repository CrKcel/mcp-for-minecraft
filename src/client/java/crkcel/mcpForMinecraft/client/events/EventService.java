package crkcel.mcpForMinecraft.client.events;

import com.google.gson.JsonArray;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import com.mojang.authlib.GameProfile;
import crkcel.mcpForMinecraft.client.net.McpWebSocketServer;
import crkcel.mcpForMinecraft.client.net.Responses;
import crkcel.mcpForMinecraft.client.survival.JsonArgs;
import crkcel.mcpForMinecraft.client.survival.SurvivalActions;
import crkcel.mcpForMinecraft.client.util.Blocks;
import crkcel.mcpForMinecraft.client.util.Format;
import net.fabricmc.fabric.api.client.message.v1.ClientReceiveMessageEvents;
import net.minecraft.client.Minecraft;
import net.minecraft.client.multiplayer.ClientLevel;
import net.minecraft.client.multiplayer.ClientPacketListener;
import net.minecraft.client.multiplayer.PlayerInfo;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.network.chat.ChatType;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.PlayerChatMessage;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.entity.monster.Enemy;
import net.minecraft.world.level.chunk.LevelChunk;
import org.java_websocket.WebSocket;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Game-event stream service. Each subscribed WebSocket connection owns an
 * isolated subscription configuration, its own streamId/seq and its own tracker
 * baselines; events are pushed with {@code server.send} (never broadcast), so
 * multiple MCP servers can subscribe independently. All collection and
 * sequencing runs on the client thread.
 */
public final class EventService {
    private static final int PROXIMITY_SCAN_INTERVAL = 5;
    private static final int PROXIMITY_MAX_PER_ROUND = 32;
    private static final int PRESENCE_SCAN_INTERVAL = 5;
    private static final int BLOCK_SCAN_INTERVAL = 10;

    private final Minecraft mc;
    private final McpWebSocketServer server;
    private final Map<WebSocket, Subscriber> subscribers = new ConcurrentHashMap<>();
    private long ticks;
    private boolean worldPresent;
    private String lastDimension;

    private static final class RegionScan {
        final EventSubscription.BlockRegion region;
        Map<BlockSnapshotDiff.Pos, String> baseline;
        String baselineDimension;
        int unloadedChunks;

        RegionScan(EventSubscription.BlockRegion region) {
            this.region = region;
        }
    }

    private static final class Subscriber {
        final WebSocket connection;
        final EventProtocol.StreamState stream;
        EventSubscription subscription = EventSubscription.defaults();
        final HealthTracker health = new HealthTracker();
        final PlayerPresenceTracker presence = new PlayerPresenceTracker();
        final ProximityTracker proximity = new ProximityTracker();
        final Map<String, RegionScan> regions = new LinkedHashMap<>();

        Subscriber(WebSocket connection) {
            this.connection = connection;
            this.stream = new EventProtocol.StreamState(UUID.randomUUID().toString());
        }
    }

    public EventService(Minecraft mc, McpWebSocketServer server) {
        this.mc = mc;
        this.server = server;
    }

    /** Registers the Fabric chat listeners; called once from the client init. */
    public void init() {
        ClientReceiveMessageEvents.CHAT.register(this::onChatMessage);
        ClientReceiveMessageEvents.GAME.register((message, overlay) -> onSystemMessage(message, overlay, true));
        ClientReceiveMessageEvents.GAME_CANCELED.register((message, overlay) -> onSystemMessage(message, overlay, false));
    }

    public void handle(WebSocket connection, JsonObject message) {
        String requestId = Responses.requestId(message);
        String op = JsonArgs.string(message, "op");
        if (!"subscribe".equals(op) && !"status".equals(op)) {
            server.send(connection, Responses.error(
                    requestId, "invalid_events_op", "op must be 'subscribe' or 'status'"));
            return;
        }
        mc.execute(() -> {
            if ("subscribe".equals(op)) {
                EventSubscription subscription;
                try {
                    subscription = EventSubscription.parse(message);
                } catch (IllegalArgumentException e) {
                    server.send(connection, Responses.error(requestId, "invalid_subscription", e.getMessage()));
                    return;
                }
                Subscriber subscriber = subscribers.computeIfAbsent(connection, Subscriber::new);
                subscriber.subscription = subscription;
                subscriber.regions.clear();
                for (EventSubscription.BlockRegion region : subscription.blockRegions()) {
                    subscriber.regions.put(region.id, new RegionScan(region));
                }
                resetTrackers(subscriber);
                server.send(connection, buildResult(subscriber, "subscribe", requestId));
                if (JsonArgs.flag(message, "snapshot", false)) {
                    emitSnapshots(subscriber);
                }
                return;
            }
            Subscriber subscriber = subscribers.get(connection);
            server.send(connection, buildResult(subscriber, "status", requestId));
        });
    }

    /** One connection closed: drop its subscription state only. */
    public void onConnectionClosed(WebSocket connection) {
        subscribers.remove(connection);
    }

    /** The MCP bridge disconnected entirely: drop every subscription. */
    public void onBridgeDisconnect() {
        subscribers.clear();
    }

    /** The game left the world (or the client is stopping): announce and rebuild baselines. */
    public void onGameDisconnect() {
        if (worldPresent) {
            emit("world_leave", lastDimension, worldData(lastDimension, "disconnect"));
        }
        worldPresent = false;
        lastDimension = null;
        for (Subscriber subscriber : subscribers.values()) {
            resetTrackers(subscriber);
        }
    }

    /** Drives the tick-snapshot collectors. Called from the client tick loop. */
    public void tick() {
        ticks++;
        LocalPlayer player = mc.player;
        ClientLevel level = mc.level;
        if (player == null || level == null) {
            if (worldPresent) {
                emit("world_leave", lastDimension, worldData(lastDimension, "disconnect"));
                worldPresent = false;
                lastDimension = null;
                for (Subscriber subscriber : subscribers.values()) {
                    resetTrackers(subscriber);
                }
            }
            return;
        }
        String dimension = level.dimension().identifier().toString();
        if (!worldPresent) {
            worldPresent = true;
            lastDimension = dimension;
            for (Subscriber subscriber : subscribers.values()) {
                resetTrackers(subscriber);
            }
            emit("world_join", dimension, worldData(dimension, "join"));
            return;
        }
        if (!dimension.equals(lastDimension)) {
            emit("world_leave", lastDimension, worldData(lastDimension, "dimension_change"));
            lastDimension = dimension;
            for (Subscriber subscriber : subscribers.values()) {
                resetTrackers(subscriber);
            }
            emit("world_join", dimension, worldData(dimension, "dimension_change"));
            return;
        }
        if (subscribers.isEmpty()) {
            return;
        }
        for (Subscriber subscriber : subscribers.values()) {
            scanHealth(subscriber);
            if (ticks % PRESENCE_SCAN_INTERVAL == 0) {
                scanPresence(subscriber);
            }
            if (ticks % PROXIMITY_SCAN_INTERVAL == 0) {
                scanProximity(subscriber);
            }
            if (ticks % BLOCK_SCAN_INTERVAL == 0) {
                scanBlocks(subscriber);
            }
        }
    }

    private void resetTrackers(Subscriber subscriber) {
        subscriber.health.reset();
        subscriber.presence.reset();
        subscriber.proximity.reset();
    }

    // ------------------------------------------------------------------
    // Chat and system messages
    // ------------------------------------------------------------------

    private void onChatMessage(
            Component message,
            PlayerChatMessage chat,
            GameProfile sender,
            ChatType.Bound bound,
            Instant receptionTimestamp) {
        if (subscribers.isEmpty()) {
            return;
        }
        String text = message.getString();
        if (text.isBlank()) {
            return;
        }
        JsonObject data = new JsonObject();
        data.addProperty("text", text);
        data.addProperty("content", chat != null ? chat.signedContent() : text);
        if (sender != null && sender.id() != null) {
            data.add("sender", EventProtocol.sender(sender.name(), sender.id().toString()));
        } else {
            data.add("sender", JsonNull.INSTANCE);
        }
        data.addProperty("signed", chat != null && chat.hasSignature());
        if (receptionTimestamp != null) {
            data.addProperty("sourceTs", receptionTimestamp.toEpochMilli());
        } else {
            data.add("sourceTs", JsonNull.INSTANCE);
        }
        emit("chat", currentDimension(), data);
    }

    private void onSystemMessage(Component message, boolean overlay, boolean visible) {
        if (subscribers.isEmpty()) {
            return;
        }
        String text = message.getString();
        if (text.isBlank()) {
            return;
        }
        JsonObject data = new JsonObject();
        data.addProperty("text", text);
        data.addProperty("overlay", overlay);
        data.addProperty("visible", visible);
        emit("system", currentDimension(), data);
    }

    // ------------------------------------------------------------------
    // Vitals, presence, proximity
    // ------------------------------------------------------------------

    private void scanHealth(Subscriber subscriber) {
        if (!subscriber.subscription.has("health")
                && !subscriber.subscription.has("hurt")
                && !subscriber.subscription.has("death")) {
            return;
        }
        LocalPlayer player = mc.player;
        if (player == null) {
            return;
        }
        HealthTracker.Snapshot snapshot = new HealthTracker.Snapshot(
                player.getHealth(),
                player.getMaxHealth(),
                player.getAbsorptionAmount(),
                player.hurtTime,
                player.isDeadOrDying());
        HealthTracker.Transition transition = subscriber.health.update(snapshot);
        if (!transition.any()) {
            return;
        }
        if (transition.healthChanged() && subscriber.subscription.has("health")) {
            JsonObject data = new JsonObject();
            data.addProperty("health", Format.round(snapshot.health(), 2));
            data.addProperty("maxHealth", snapshot.maxHealth());
            data.addProperty("absorption", Format.round(snapshot.absorption(), 2));
            data.addProperty("previousHealth", Format.round(snapshot.health() + transition.amount(), 2));
            data.addProperty("previousAbsorption", Format.round(snapshot.absorption(), 2));
            data.addProperty("snapshot", false);
            send(subscriber, "health", currentDimension(), data);
        }
        if (transition.hurt() && subscriber.subscription.has("hurt")) {
            JsonObject data = new JsonObject();
            data.addProperty("health", Format.round(snapshot.health(), 2));
            data.addProperty("maxHealth", snapshot.maxHealth());
            data.addProperty("absorption", Format.round(snapshot.absorption(), 2));
            data.addProperty("amount", Format.round(transition.amount(), 2));
            data.addProperty("hurtTime", snapshot.hurtTime());
            send(subscriber, "hurt", currentDimension(), data);
        }
        if (transition.death() && subscriber.subscription.has("death")) {
            JsonObject data = new JsonObject();
            data.addProperty("health", 0);
            data.addProperty("maxHealth", snapshot.maxHealth());
            data.add("pos", EventProtocol.position(player.getX(), player.getY(), player.getZ()));
            send(subscriber, "death", currentDimension(), data);
        }
    }

    private void scanPresence(Subscriber subscriber) {
        if (!subscriber.subscription.has("player_join") && !subscriber.subscription.has("player_leave")) {
            return;
        }
        ClientPacketListener listener = mc.getConnection();
        if (listener == null) {
            return;
        }
        Map<String, String> online = new HashMap<>();
        for (PlayerInfo info : listener.getOnlinePlayers()) {
            GameProfile profile = info.getProfile();
            online.put(profile.id().toString(), profile.name());
        }
        for (PlayerPresenceTracker.Event event : subscriber.presence.update(online)) {
            String kind = "player_" + event.kind();
            if (!subscriber.subscription.has(kind)) {
                continue;
            }
            JsonObject data = new JsonObject();
            data.addProperty("name", event.name());
            data.addProperty("uuid", event.uuid());
            send(subscriber, kind, currentDimension(), data);
        }
    }

    private void scanProximity(Subscriber subscriber) {
        EventSubscription.EntityNear config = proximityConfig(subscriber);
        if (config == null) {
            return;
        }
        var player = mc.player;
        if (player == null) {
            return;
        }
        List<LivingEntity> nearby = collectNearby(config);
        Map<String, LivingEntity> byUuid = new HashMap<>();
        List<ProximityTracker.Candidate> candidates = new ArrayList<>(nearby.size());
        for (LivingEntity living : nearby) {
            String uuid = living.getUUID().toString();
            byUuid.put(uuid, living);
            candidates.add(new ProximityTracker.Candidate(uuid, player.distanceTo(living)));
        }
        for (String uuid : subscriber.proximity.update(
                candidates, ticks, config.cooldownTicks, PROXIMITY_MAX_PER_ROUND)) {
            LivingEntity living = byUuid.get(uuid);
            if (living != null) {
                send(subscriber, "entity_near", currentDimension(), entityData(living, "enter"));
            }
        }
    }

    private EventSubscription.EntityNear proximityConfig(Subscriber subscriber) {
        if (!subscriber.subscription.has("entity_near")) {
            return null;
        }
        return subscriber.subscription.entityNear();
    }

    /** Living entities passing the type/hostile/radius filter, nearest first. */
    private List<LivingEntity> collectNearby(EventSubscription.EntityNear config) {
        LocalPlayer player = mc.player;
        ClientLevel level = mc.level;
        if (player == null || level == null) {
            return List.of();
        }
        List<LivingEntity> matches = new ArrayList<>();
        for (Entity entity : level.entitiesForRendering()) {
            if (entity == player || !(entity instanceof LivingEntity living)) {
                continue;
            }
            if (config.hostile != null && (living instanceof Enemy) != config.hostile) {
                continue;
            }
            if (config.type != null && !SurvivalActions.matchesFilter(entity, config.type)) {
                continue;
            }
            if (player.distanceTo(entity) > config.radius) {
                continue;
            }
            matches.add(living);
        }
        matches.sort(Comparator.comparingDouble(player::distanceTo));
        return matches;
    }

    private JsonObject entityData(LivingEntity living, String transition) {
        LocalPlayer player = mc.player;
        JsonObject data = new JsonObject();
        data.addProperty("uuid", living.getUUID().toString());
        data.addProperty("type", BuiltInRegistries.ENTITY_TYPE.getKey(living.getType()).toString());
        data.addProperty("name", living.getName().getString());
        data.addProperty("x", Format.round(living.getX(), 2));
        data.addProperty("y", Format.round(living.getY(), 2));
        data.addProperty("z", Format.round(living.getZ(), 2));
        data.addProperty("distance", player == null ? 0 : Format.round(player.distanceTo(living), 2));
        data.addProperty("health", Format.round(living.getHealth(), 2));
        data.addProperty("maxHealth", living.getMaxHealth());
        data.addProperty("hostile", living instanceof Enemy);
        data.addProperty("transition", transition);
        return data;
    }

    // ------------------------------------------------------------------
    // Watched block regions
    // ------------------------------------------------------------------

    private void scanBlocks(Subscriber subscriber) {
        if (!subscriber.subscription.has("block_change") || subscriber.regions.isEmpty()) {
            return;
        }
        ClientLevel level = mc.level;
        if (level == null) {
            return;
        }
        String dimension = level.dimension().identifier().toString();
        for (RegionScan scan : subscriber.regions.values()) {
            if (scan.baseline != null && !dimension.equals(scan.baselineDimension)) {
                sendBlockEvent(subscriber, scan, BlockSnapshotDiff.Result.EMPTY, true, "dimension_change");
                scan.baseline = null;
            }
            Map<BlockSnapshotDiff.Pos, String> snapshot = sampleRegion(level, scan);
            if (snapshot == null) {
                if (scan.baseline != null) {
                    sendBlockEvent(subscriber, scan, BlockSnapshotDiff.Result.EMPTY, true, "chunk_unloaded");
                    scan.baseline = null;
                }
                continue;
            }
            if (scan.baseline == null) {
                scan.baseline = snapshot;
                scan.baselineDimension = dimension;
                continue;
            }
            BlockSnapshotDiff.Result diff = BlockSnapshotDiff.diff(scan.baseline, snapshot);
            scan.baseline = snapshot;
            scan.baselineDimension = dimension;
            if (diff.changeCount() > 0) {
                sendBlockEvent(subscriber, scan, diff, false, null);
            }
        }
    }

    /**
     * Samples one region; null when any required chunk is not loaded (unknown
     * is never treated as air). Y coordinates outside the world are skipped.
     */
    private Map<BlockSnapshotDiff.Pos, String> sampleRegion(ClientLevel level, RegionScan scan) {
        EventSubscription.BlockRegion region = scan.region;
        int chunkX1 = region.minX >> 4;
        int chunkX2 = region.maxX >> 4;
        int chunkZ1 = region.minZ >> 4;
        int chunkZ2 = region.maxZ >> 4;
        Map<Long, LevelChunk> chunks = new HashMap<>();
        int unloaded = 0;
        for (int cx = chunkX1; cx <= chunkX2; cx++) {
            for (int cz = chunkZ1; cz <= chunkZ2; cz++) {
                LevelChunk chunk = level.getChunkSource().getChunkNow(cx, cz);
                if (chunk == null) {
                    unloaded++;
                } else {
                    chunks.put(Format.chunkKey(cx, cz), chunk);
                }
            }
        }
        scan.unloadedChunks = unloaded;
        if (unloaded > 0) {
            return null;
        }
        int minY = Math.max(region.minY, level.getMinY());
        int maxY = Math.min(region.maxY, level.getMaxY());
        Map<BlockSnapshotDiff.Pos, String> snapshot = new HashMap<>();
        for (int y = minY; y <= maxY; y++) {
            for (int x = region.minX; x <= region.maxX; x++) {
                for (int z = region.minZ; z <= region.maxZ; z++) {
                    LevelChunk chunk = chunks.get(Format.chunkKey(x >> 4, z >> 4));
                    if (chunk == null) {
                        continue;
                    }
                    snapshot.put(new BlockSnapshotDiff.Pos(x, y, z),
                            Blocks.stringify(chunk.getBlockState(new BlockPos(x, y, z))));
                }
            }
        }
        return snapshot;
    }

    private void sendBlockEvent(
            Subscriber subscriber,
            RegionScan scan,
            BlockSnapshotDiff.Result diff,
            boolean reset,
            String reason) {
        EventSubscription.BlockRegion region = scan.region;
        JsonObject data = new JsonObject();
        data.addProperty("regionId", region.id);
        data.add("from", EventProtocol.position(region.minX, region.minY, region.minZ));
        data.add("to", EventProtocol.position(region.maxX, region.maxY, region.maxZ));
        data.addProperty("changeCount", diff.changeCount());
        data.add("changes", BlockSnapshotDiff.changesJson(diff.changes()));
        data.addProperty("truncated", diff.truncated());
        data.addProperty("reset", reset);
        if (reason != null) {
            data.addProperty("reason", reason);
        }
        send(subscriber, "block_change", currentDimension(), data);
    }

    // ------------------------------------------------------------------
    // Snapshots and emission
    // ------------------------------------------------------------------

    private void emitSnapshots(Subscriber subscriber) {
        LocalPlayer player = mc.player;
        if (player == null || mc.level == null) {
            return;
        }
        if (subscriber.subscription.has("health")) {
            JsonObject data = new JsonObject();
            data.addProperty("health", Format.round(player.getHealth(), 2));
            data.addProperty("maxHealth", player.getMaxHealth());
            data.addProperty("absorption", Format.round(player.getAbsorptionAmount(), 2));
            data.addProperty("previousHealth", Format.round(player.getHealth(), 2));
            data.addProperty("previousAbsorption", Format.round(player.getAbsorptionAmount(), 2));
            data.addProperty("snapshot", true);
            send(subscriber, "health", currentDimension(), data);
        }
        EventSubscription.EntityNear config = proximityConfig(subscriber);
        if (config != null) {
            List<LivingEntity> nearby = collectNearby(config);
            List<String> uuids = new ArrayList<>(nearby.size());
            for (LivingEntity living : nearby) {
                String uuid = living.getUUID().toString();
                uuids.add(uuid);
                send(subscriber, "entity_near", currentDimension(), entityData(living, "snapshot"));
            }
            subscriber.proximity.markSnapshot(uuids, ticks);
        }
    }

    private void emit(String event, String dimension, JsonObject data) {
        for (Subscriber subscriber : subscribers.values()) {
            if (subscriber.subscription.has(event)) {
                send(subscriber, event, dimension, data);
            }
        }
    }

    private void send(Subscriber subscriber, String event, String dimension, JsonObject data) {
        long seq = subscriber.stream.nextSeq();
        server.send(subscriber.connection, EventProtocol.envelope(
                subscriber.stream.streamId(), seq, ticks, event, dimension, data));
    }

    private String currentDimension() {
        return mc.level != null ? mc.level.dimension().identifier().toString() : null;
    }

    private static JsonObject worldData(String dimension, String reason) {
        JsonObject data = new JsonObject();
        if (dimension == null) {
            data.add("dimension", JsonNull.INSTANCE);
        } else {
            data.addProperty("dimension", dimension);
        }
        data.addProperty("reason", reason);
        return data;
    }

    // ------------------------------------------------------------------
    // eventsResult
    // ------------------------------------------------------------------

    private JsonObject buildResult(Subscriber subscriber, String op, String requestId) {
        JsonObject result = new JsonObject();
        result.addProperty("type", "eventsResult");
        if (requestId != null) {
            result.addProperty("requestId", requestId);
        }
        result.addProperty("op", op);
        if (subscriber == null) {
            result.addProperty("streamId", "");
            result.addProperty("seq", 0);
            result.add("cursor", JsonNull.INSTANCE);
            result.add("subscription", EventSubscription.defaults().toJson());
        } else {
            result.addProperty("streamId", subscriber.stream.streamId());
            result.addProperty("seq", subscriber.stream.seq());
            result.addProperty("cursor", subscriber.stream.cursor());
            result.add("subscription", subscriber.subscription.toJson());
        }
        boolean inWorld = mc.player != null && mc.level != null;
        result.addProperty("inWorld", inWorld);
        String dimension = inWorld && mc.level != null
                ? mc.level.dimension().identifier().toString()
                : null;
        if (dimension != null) {
            result.addProperty("dimension", dimension);
        } else {
            result.add("dimension", JsonNull.INSTANCE);
        }
        result.add("blockStatus", blockStatus(subscriber, dimension));
        return result;
    }

    private static JsonArray blockStatus(Subscriber subscriber, String dimension) {
        JsonArray blockStatus = new JsonArray();
        if (subscriber != null) {
            for (RegionScan scan : subscriber.regions.values()) {
                JsonObject entry = new JsonObject();
                entry.addProperty("id", scan.region.id);
                entry.addProperty("active", scan.baseline != null);
                entry.addProperty("stale", scan.baseline != null
                        && dimension != null && !dimension.equals(scan.baselineDimension));
                entry.addProperty("unloadedChunks", scan.unloadedChunks);
                blockStatus.add(entry);
            }
        }
        return blockStatus;
    }
}
