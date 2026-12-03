package crkcel.mcpForMinecraft.client.jobs;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class DecorAllowlistTest {
    @Test
    void allowsTheSupportedDecorations() {
        assertTrue(DecorAllowlist.allows("minecraft:item_frame"));
        assertTrue(DecorAllowlist.allows("minecraft:glow_item_frame"));
        assertTrue(DecorAllowlist.allows("minecraft:armor_stand"));
        assertTrue(DecorAllowlist.allows("minecraft:painting"));
        assertTrue(DecorAllowlist.allows("minecraft:leash_knot"));
    }

    @Test
    void rejectsEverythingElse() {
        assertFalse(DecorAllowlist.allows("minecraft:zombie"));
        assertFalse(DecorAllowlist.allows("minecraft:item"));
        assertFalse(DecorAllowlist.allows("item_frame"));
        assertFalse(DecorAllowlist.allows(""));
        assertFalse(DecorAllowlist.allows("mod:item_frame"));
    }
}
