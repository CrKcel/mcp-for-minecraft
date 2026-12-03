package crkcel.mcpForMinecraft.client.testutil;

import net.minecraft.SharedConstants;
import net.minecraft.server.Bootstrap;

/**
 * Boots the vanilla registries once per test JVM so tests can use real block
 * states, entity types and SNBT without a running client.
 */
public final class GameBootstrap {
    private static boolean bootstrapped;

    private GameBootstrap() {
    }

    public static synchronized void ensure() {
        if (bootstrapped) {
            return;
        }
        SharedConstants.tryDetectVersion();
        Bootstrap.bootStrap();
        bootstrapped = true;
    }
}
