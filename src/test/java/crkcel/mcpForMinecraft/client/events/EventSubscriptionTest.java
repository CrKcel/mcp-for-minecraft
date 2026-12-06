package crkcel.mcpForMinecraft.client.events;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class EventSubscriptionTest {
    private static JsonObject json(String text) {
        return JsonParser.parseString(text).getAsJsonObject();
    }

    @Test
    void emptyRequestUsesDefaultEventsAndNoOptionalCollectors() {
        EventSubscription subscription = EventSubscription.parse(new JsonObject());
        assertEquals(EventSubscription.DEFAULT_EVENTS, subscription.events());
        assertTrue(subscription.has("chat"));
        assertTrue(subscription.has("world_join"));
        assertFalse(subscription.has("entity_near"));
        assertFalse(subscription.has("block_change"));
        assertNull(subscription.entityNear());
        assertTrue(subscription.blockRegions().isEmpty());
    }

    @Test
    void explicitEmptyEventsDisablesEverything() {
        EventSubscription subscription = EventSubscription.parse(json(
                "{\"events\":[],\"entityNear\":null,\"blockRegions\":[]}"));
        assertTrue(subscription.events().isEmpty());
        assertNull(subscription.entityNear());
        assertTrue(subscription.blockRegions().isEmpty());
    }

    @Test
    void subscribeIsFullReplacement() {
        EventSubscription subscription = EventSubscription.parse(json("{\"events\":[\"hurt\"]}"));
        assertEquals(1, subscription.events().size());
        assertTrue(subscription.has("hurt"));
        assertFalse(subscription.has("chat"));
    }

    @Test
    void unknownEventTypeIsRejected() {
        assertThrows(IllegalArgumentException.class,
                () -> EventSubscription.parse(json("{\"events\":[\"chat\",\"explosion\"]}")));
    }

    @Test
    void nonArrayEventsIsRejected() {
        assertThrows(IllegalArgumentException.class,
                () -> EventSubscription.parse(json("{\"events\":\"chat\"}")));
    }

    @Test
    void entityNearDefaultsAndBounds() {
        EventSubscription subscription = EventSubscription.parse(json("{\"entityNear\":{}}"));
        EventSubscription.EntityNear entityNear = subscription.entityNear();
        assertNotNull(entityNear);
        assertEquals(16, entityNear.radius);
        assertEquals(40, entityNear.cooldownTicks);
        assertNull(entityNear.type);
        assertNull(entityNear.hostile);

        EventSubscription full = EventSubscription.parse(json(
                "{\"entityNear\":{\"radius\":32,\"type\":\"zombie\",\"hostile\":true,\"cooldownTicks\":0}}"));
        assertEquals(32, full.entityNear().radius);
        assertEquals("zombie", full.entityNear().type);
        assertEquals(Boolean.TRUE, full.entityNear().hostile);
        assertEquals(0, full.entityNear().cooldownTicks);

        assertThrows(IllegalArgumentException.class,
                () -> EventSubscription.parse(json("{\"entityNear\":{\"radius\":0}}")));
        assertThrows(IllegalArgumentException.class,
                () -> EventSubscription.parse(json("{\"entityNear\":{\"radius\":97}}")));
        assertThrows(IllegalArgumentException.class,
                () -> EventSubscription.parse(json("{\"entityNear\":{\"cooldownTicks\":201}}")));
        assertThrows(IllegalArgumentException.class,
                () -> EventSubscription.parse(json("{\"entityNear\":{\"hostile\":\"yes\"}}")));
    }

    @Test
    void blockRegionCornersAreNormalized() {
        EventSubscription subscription = EventSubscription.parse(json(
                "{\"blockRegions\":[{\"id\":\"base\",\"from\":[10,70,10],\"to\":[0,60,0]}]}"));
        EventSubscription.BlockRegion region = subscription.blockRegions().getFirst();
        assertEquals("base", region.id);
        assertEquals(0, region.minX);
        assertEquals(60, region.minY);
        assertEquals(0, region.minZ);
        assertEquals(10, region.maxX);
        assertEquals(70, region.maxY);
        assertEquals(10, region.maxZ);
        assertEquals(11L * 11L * 11L, region.volume());
    }

    @Test
    void blockRegionVolumeLimitIsEnforced() {
        // 16 x 16 x 16 = 4096 exactly: allowed.
        EventSubscription atLimit = EventSubscription.parse(json(
                "{\"blockRegions\":[{\"from\":[0,0,0],\"to\":[15,15,15]}]}"));
        assertEquals(4096L, atLimit.blockRegions().getFirst().volume());
        // 16 x 16 x 17 = 4352: rejected.
        assertThrows(IllegalArgumentException.class, () -> EventSubscription.parse(json(
                "{\"blockRegions\":[{\"from\":[0,0,0],\"to\":[15,15,16]}]}")));
    }

    @Test
    void blockRegionVolumeUsesLongArithmetic() {
        // Huge span must not overflow into a small value.
        assertThrows(IllegalArgumentException.class, () -> EventSubscription.parse(json(
                "{\"blockRegions\":[{\"from\":[-2000000000,0,-2000000000],\"to\":[2000000000,1,2000000000]}]}")));
    }

    @Test
    void blockRegionCountAndTotalVolumeLimits() {
        String fiveRegions = "{\"blockRegions\":[" +
                "{\"from\":[0,0,0],\"to\":[1,1,1]}," +
                "{\"from\":[10,0,0],\"to\":[11,1,1]}," +
                "{\"from\":[20,0,0],\"to\":[21,1,1]}," +
                "{\"from\":[30,0,0],\"to\":[31,1,1]}," +
                "{\"from\":[40,0,0],\"to\":[41,1,1]}]}";
        assertThrows(IllegalArgumentException.class,
                () -> EventSubscription.parse(json(fiveRegions)));

        // Two regions of 4096 each exceed the 4096 total budget.
        String twoLarge = "{\"blockRegions\":[" +
                "{\"from\":[0,0,0],\"to\":[15,15,15]}," +
                "{\"from\":[100,0,0],\"to\":[115,15,15]}]}";
        assertThrows(IllegalArgumentException.class,
                () -> EventSubscription.parse(json(twoLarge)));
    }

    @Test
    void regionIdsAreUniqueAndValidated() {
        String duplicate = "{\"blockRegions\":[" +
                "{\"id\":\"base\",\"from\":[0,0,0],\"to\":[1,1,1]}," +
                "{\"id\":\"base\",\"from\":[10,0,0],\"to\":[11,1,1]}]}";
        assertThrows(IllegalArgumentException.class,
                () -> EventSubscription.parse(json(duplicate)));
        assertThrows(IllegalArgumentException.class, () -> EventSubscription.parse(json(
                "{\"blockRegions\":[{\"id\":\"bad id!\",\"from\":[0,0,0],\"to\":[1,1,1]}]}")));
    }

    @Test
    void defaultRegionIdsAreGenerated() {
        EventSubscription subscription = EventSubscription.parse(json(
                "{\"blockRegions\":[{\"from\":[0,0,0],\"to\":[1,1,1]},{\"from\":[5,0,0],\"to\":[6,1,1]}]}"));
        assertEquals("region1", subscription.blockRegions().get(0).id);
        assertEquals("region2", subscription.blockRegions().get(1).id);
    }

    @Test
    void badRegionShapeIsRejected() {
        assertThrows(IllegalArgumentException.class, () -> EventSubscription.parse(json(
                "{\"blockRegions\":[{\"from\":[0,0],\"to\":[1,1,1]}]}")));
        assertThrows(IllegalArgumentException.class, () -> EventSubscription.parse(json(
                "{\"blockRegions\":[{\"from\":[0,0,0.5],\"to\":[1,1,1]}]}")));
        assertThrows(IllegalArgumentException.class, () -> EventSubscription.parse(json(
                "{\"blockRegions\":[{\"to\":[1,1,1]}]}")));
    }

    @Test
    void toJsonRoundTripsNormalizedForm() {
        EventSubscription subscription = EventSubscription.parse(json(
                "{\"events\":[\"chat\",\"hurt\"],"
                        + "\"entityNear\":{\"radius\":8},"
                        + "\"blockRegions\":[{\"id\":\"base\",\"from\":[5,5,5],\"to\":[0,0,0]}]}"));
        JsonObject serialized = subscription.toJson();
        JsonArray events = serialized.getAsJsonArray("events");
        assertEquals(2, events.size());
        assertTrue(serialized.get("entityNear").isJsonObject());
        JsonObject region = serialized.getAsJsonArray("blockRegions").get(0).getAsJsonObject();
        assertEquals("base", region.get("id").getAsString());
        assertEquals(0, region.getAsJsonArray("from").get(0).getAsInt());
        assertEquals(5, region.getAsJsonArray("to").get(0).getAsInt());
    }
}
