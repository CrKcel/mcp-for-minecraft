package crkcel.mcpForMinecraft.client.testutil;

import net.minecraft.world.level.block.Blocks;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertTrue;

class GameBootstrapTest {
    @BeforeAll
    static void bootstrap() {
        GameBootstrap.ensure();
    }

    @Test
    void registriesAreUsable() {
        assertTrue(Blocks.AIR.defaultBlockState().isAir());
        assertTrue(Blocks.STONE.defaultBlockState().is(Blocks.STONE));
    }
}
