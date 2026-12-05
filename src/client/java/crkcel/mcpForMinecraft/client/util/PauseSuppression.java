package crkcel.mcpForMinecraft.client.util;

/**
 * Global toggle for keeping singleplayer ticking and preventing focus-loss
 * auto-pause while an MCP bridge client is connected.
 */
public final class PauseSuppression {
    private static volatile boolean active;

    private PauseSuppression() {
    }

    public static boolean isActive() {
        return active;
    }

    public static void setActive(boolean value) {
        active = value;
    }
}
