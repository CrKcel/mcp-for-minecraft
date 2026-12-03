package crkcel.mcpForMinecraft.client.events;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * Immutable event subscription configuration plus its defensive JSON parsing.
 * A subscribe request is a full replacement: absent sections fall back to the
 * defaults, and an explicit {@code events: []} (with no entity/block config)
 * disables all collection. Pure logic — no Minecraft types — so it can be unit
 * tested directly.
 */
public final class EventSubscription {
    public static final Set<String> KNOWN_EVENTS = Set.of(
            "chat", "system", "health", "hurt", "death", "entity_near",
            "player_join", "player_leave", "block_change", "world_join", "world_leave");

    public static final Set<String> DEFAULT_EVENTS = Set.of(
            "chat", "system", "health", "hurt", "death",
            "player_join", "player_leave", "world_join", "world_leave");

    public static final int MAX_BLOCK_REGIONS = 4;
    public static final int MAX_REGION_VOLUME = 4096;
    public static final int MAX_TOTAL_VOLUME = 4096;
    public static final int MAX_ENTITY_RADIUS = 96;
    public static final int MAX_COOLDOWN_TICKS = 200;
    private static final int DEFAULT_ENTITY_RADIUS = 16;
    private static final int DEFAULT_COOLDOWN_TICKS = 40;

    /** Entity-proximity section of a subscription. */
    public static final class EntityNear {
        public final int radius;
        public final String type;
        public final Boolean hostile;
        public final int cooldownTicks;

        EntityNear(int radius, String type, Boolean hostile, int cooldownTicks) {
            this.radius = radius;
            this.type = type;
            this.hostile = hostile;
            this.cooldownTicks = cooldownTicks;
        }

        public JsonObject toJson() {
            JsonObject json = new JsonObject();
            json.addProperty("radius", radius);
            if (type != null) {
                json.addProperty("type", type);
            }
            if (hostile != null) {
                json.addProperty("hostile", hostile);
            }
            json.addProperty("cooldownTicks", cooldownTicks);
            return json;
        }
    }

    /** One watched block region, normalized to min/max corners (inclusive). */
    public static final class BlockRegion {
        public final String id;
        public final int minX;
        public final int minY;
        public final int minZ;
        public final int maxX;
        public final int maxY;
        public final int maxZ;

        BlockRegion(String id, int x1, int y1, int z1, int x2, int y2, int z2) {
            this.id = id;
            this.minX = Math.min(x1, x2);
            this.minY = Math.min(y1, y2);
            this.minZ = Math.min(z1, z2);
            this.maxX = Math.max(x1, x2);
            this.maxY = Math.max(y1, y2);
            this.maxZ = Math.max(z1, z2);
        }

        public long volume() {
            return (long) (maxX - minX + 1) * (maxY - minY + 1) * (maxZ - minZ + 1);
        }

        public JsonObject toJson() {
            JsonObject json = new JsonObject();
            json.addProperty("id", id);
            json.add("from", triple(minX, minY, minZ));
            json.add("to", triple(maxX, maxY, maxZ));
            return json;
        }

        private static JsonArray triple(int x, int y, int z) {
            JsonArray array = new JsonArray();
            array.add(x);
            array.add(y);
            array.add(z);
            return array;
        }
    }

    private final Set<String> events;
    private final EntityNear entityNear;
    private final List<BlockRegion> blockRegions;

    private EventSubscription(Set<String> events, EntityNear entityNear, List<BlockRegion> blockRegions) {
        this.events = Set.copyOf(events);
        this.entityNear = entityNear;
        this.blockRegions = List.copyOf(blockRegions);
    }

    public static EventSubscription defaults() {
        return new EventSubscription(DEFAULT_EVENTS, null, List.of());
    }

    public boolean has(String event) {
        return events.contains(event);
    }

    public Set<String> events() {
        return events;
    }

    public EntityNear entityNear() {
        return entityNear;
    }

    public List<BlockRegion> blockRegions() {
        return blockRegions;
    }

    public JsonObject toJson() {
        JsonObject json = new JsonObject();
        JsonArray eventArray = new JsonArray();
        for (String event : events) {
            eventArray.add(event);
        }
        json.add("events", eventArray);
        if (entityNear == null) {
            json.add("entityNear", JsonNull.INSTANCE);
        } else {
            json.add("entityNear", entityNear.toJson());
        }
        JsonArray regions = new JsonArray();
        for (BlockRegion region : blockRegions) {
            regions.add(region.toJson());
        }
        json.add("blockRegions", regions);
        return json;
    }

    /**
     * Parses a full subscribe configuration. Absent fields fall back to the
     * defaults; invalid shapes throw IllegalArgumentException.
     */
    public static EventSubscription parse(JsonObject message) {
        Set<String> events = new LinkedHashSet<>(DEFAULT_EVENTS);
        if (message.has("events") && !message.get("events").isJsonNull()) {
            if (!message.get("events").isJsonArray()) {
                throw new IllegalArgumentException("'events' must be an array");
            }
            events = new LinkedHashSet<>();
            for (JsonElement element : message.getAsJsonArray("events")) {
                if (!element.isJsonPrimitive() || !element.getAsJsonPrimitive().isString()) {
                    throw new IllegalArgumentException("'events' entries must be strings");
                }
                String event = element.getAsString();
                if (!KNOWN_EVENTS.contains(event)) {
                    throw new IllegalArgumentException("unknown event type: " + event);
                }
                events.add(event);
            }
        }
        EntityNear entityNear = null;
        if (message.has("entityNear") && !message.get("entityNear").isJsonNull()) {
            if (!message.get("entityNear").isJsonObject()) {
                throw new IllegalArgumentException("'entityNear' must be an object or null");
            }
            entityNear = parseEntityNear(message.getAsJsonObject("entityNear"));
        }
        List<BlockRegion> blockRegions = List.of();
        if (message.has("blockRegions") && !message.get("blockRegions").isJsonNull()) {
            if (!message.get("blockRegions").isJsonArray()) {
                throw new IllegalArgumentException("'blockRegions' must be an array");
            }
            blockRegions = parseBlockRegions(message.getAsJsonArray("blockRegions"));
        }
        if (entityNear == null && events.contains("entity_near")) {
            entityNear = new EntityNear(DEFAULT_ENTITY_RADIUS, null, null, DEFAULT_COOLDOWN_TICKS);
        }
        return new EventSubscription(events, entityNear, blockRegions);
    }

    private static EntityNear parseEntityNear(JsonObject json) {
        int radius = DEFAULT_ENTITY_RADIUS;
        if (json.has("radius") && !json.get("radius").isJsonNull()) {
            radius = intValue(json, "radius");
            if (radius < 1 || radius > MAX_ENTITY_RADIUS) {
                throw new IllegalArgumentException("entityNear.radius must be 1-" + MAX_ENTITY_RADIUS);
            }
        }
        int cooldown = DEFAULT_COOLDOWN_TICKS;
        if (json.has("cooldownTicks") && !json.get("cooldownTicks").isJsonNull()) {
            cooldown = intValue(json, "cooldownTicks");
            if (cooldown < 0 || cooldown > MAX_COOLDOWN_TICKS) {
                throw new IllegalArgumentException("entityNear.cooldownTicks must be 0-" + MAX_COOLDOWN_TICKS);
            }
        }
        String type = null;
        if (json.has("type") && !json.get("type").isJsonNull()) {
            if (!json.get("type").isJsonPrimitive() || !json.getAsJsonPrimitive("type").isString()) {
                throw new IllegalArgumentException("entityNear.type must be a string");
            }
            type = json.get("type").getAsString();
            if (type.isBlank() || type.length() > 64) {
                throw new IllegalArgumentException("entityNear.type must be 1-64 characters");
            }
        }
        Boolean hostile = null;
        if (json.has("hostile") && !json.get("hostile").isJsonNull()) {
            if (!json.get("hostile").isJsonPrimitive() || !json.getAsJsonPrimitive("hostile").isBoolean()) {
                throw new IllegalArgumentException("entityNear.hostile must be a boolean");
            }
            hostile = json.get("hostile").getAsBoolean();
        }
        return new EntityNear(radius, type, hostile, cooldown);
    }

    private static List<BlockRegion> parseBlockRegions(JsonArray array) {
        if (array.size() > MAX_BLOCK_REGIONS) {
            throw new IllegalArgumentException("at most " + MAX_BLOCK_REGIONS + " block regions are allowed");
        }
        Set<String> ids = new LinkedHashSet<>();
        List<BlockRegion> regions = new ArrayList<>(array.size());
        long totalVolume = 0;
        for (int i = 0; i < array.size(); i++) {
            JsonElement element = array.get(i);
            if (!element.isJsonObject()) {
                throw new IllegalArgumentException("blockRegions[" + i + "] must be an object");
            }
            JsonObject json = element.getAsJsonObject();
            String id = "region" + (i + 1);
            if (json.has("id") && !json.get("id").isJsonNull()) {
                if (!json.get("id").isJsonPrimitive() || !json.getAsJsonPrimitive("id").isString()) {
                    throw new IllegalArgumentException("blockRegions[" + i + "].id must be a string");
                }
                id = json.get("id").getAsString();
                if (!id.matches("[A-Za-z0-9_-]{1,32}")) {
                    throw new IllegalArgumentException(
                            "blockRegions[" + i + "].id must match [A-Za-z0-9_-]{1,32}");
                }
                if (!ids.add(id)) {
                    throw new IllegalArgumentException("duplicate block region id: " + id);
                }
            } else {
                ids.add(id);
            }
            int[] from = intTriple(json, "from", i);
            int[] to = intTriple(json, "to", i);
            BlockRegion region = new BlockRegion(id, from[0], from[1], from[2], to[0], to[1], to[2]);
            long volume = region.volume();
            if (volume > MAX_REGION_VOLUME) {
                throw new IllegalArgumentException("blockRegions[" + i + "] covers " + volume
                        + " blocks; the limit is " + MAX_REGION_VOLUME);
            }
            totalVolume += volume;
            if (totalVolume > MAX_TOTAL_VOLUME) {
                throw new IllegalArgumentException("block regions cover " + totalVolume
                        + " blocks in total; the limit is " + MAX_TOTAL_VOLUME);
            }
            regions.add(region);
        }
        return regions;
    }

    private static int[] intTriple(JsonObject json, String key, int index) {
        if (!json.has(key) || !json.get(key).isJsonArray() || json.getAsJsonArray(key).size() != 3) {
            throw new IllegalArgumentException("blockRegions[" + index + "]." + key + " must be [x, y, z]");
        }
        JsonArray array = json.getAsJsonArray(key);
        int[] values = new int[3];
        for (int axis = 0; axis < 3; axis++) {
            JsonElement value = array.get(axis);
            if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isNumber()) {
                throw new IllegalArgumentException("blockRegions[" + index + "]." + key + " must be integers");
            }
            try {
                double asDouble = value.getAsDouble();
                if (asDouble % 1 != 0 || asDouble < Integer.MIN_VALUE || asDouble > Integer.MAX_VALUE) {
                    throw new IllegalArgumentException("blockRegions[" + index + "]." + key + " must be integers");
                }
                values[axis] = (int) asDouble;
            } catch (NumberFormatException e) {
                throw new IllegalArgumentException("blockRegions[" + index + "]." + key + " must be integers");
            }
        }
        return values;
    }

    private static int intValue(JsonObject json, String key) {
        if (!json.get(key).isJsonPrimitive() || !json.getAsJsonPrimitive(key).isNumber()) {
            throw new IllegalArgumentException("'" + key + "' must be an integer");
        }
        try {
            double asDouble = json.get(key).getAsDouble();
            if (asDouble % 1 != 0 || asDouble < Integer.MIN_VALUE || asDouble > Integer.MAX_VALUE) {
                throw new IllegalArgumentException("'" + key + "' must be an integer");
            }
            return (int) asDouble;
        } catch (NumberFormatException e) {
            throw new IllegalArgumentException("'" + key + "' must be an integer");
        }
    }
}
