package crkcel.mcpForMinecraft.client.util;

import crkcel.mcpForMinecraft.client.testutil.GameBootstrap;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;

class BlocksTest {
    @BeforeAll
    static void bootstrap() {
        GameBootstrap.ensure();
    }

    @Test
    void parsesPlainBlockIds() {
        var state = Blocks.parse("minecraft:stone");
        assertNotNull(state);
        assertEquals(net.minecraft.world.level.block.Blocks.STONE, state.getBlock());
        assertEquals("minecraft:stone", Blocks.stringify(state));
    }

    @Test
    void defaultsToMinecraftNamespace() {
        var state = Blocks.parse("stone");
        assertNotNull(state);
        assertEquals(net.minecraft.world.level.block.Blocks.STONE, state.getBlock());
    }

    @Test
    void parsesPropertiesAndToleratesWhitespace() {
        var state = Blocks.parse("  oak_stairs[ waterlogged=true , half=top ] ");
        assertNotNull(state);
        assertEquals("minecraft:oak_stairs[facing=north,half=top,shape=straight,waterlogged=true]",
                Blocks.stringify(state));
    }

    @Test
    void stringifySortsPropertiesByName() {
        var state = Blocks.parse("minecraft:oak_stairs[waterlogged=true,half=top,facing=west]");
        assertNotNull(state);
        assertEquals("minecraft:oak_stairs[facing=west,half=top,shape=straight,waterlogged=true]",
                Blocks.stringify(state));
    }

    @Test
    void rejectsUnknownBlocks() {
        assertNull(Blocks.parse("minecraft:not_a_real_block"));
        assertNull(Blocks.parse("not_a_real_block"));
    }

    @Test
    void rejectsMalformedSpecs() {
        assertNull(Blocks.parse(null));
        assertNull(Blocks.parse(""));
        assertNull(Blocks.parse("   "));
        assertNull(Blocks.parse("minecraft:oak_stairs[facing=east"));
        assertNull(Blocks.parse("minecraft:oak_stairs[bogus=1]"));
        assertNull(Blocks.parse("minecraft:oak_stairs[facing=up]"));
        assertNull(Blocks.parse("minecraft:oak_stairs[facing]"));
        assertNull(Blocks.parse("minecraft:oak_stairs[=east]"));
    }
}
