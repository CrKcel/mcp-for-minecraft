package crkcel.mcpForMinecraft.client.util;

import net.minecraft.client.Minecraft;

/** Read-only client state helpers shared by the services (formerly copy-pasted). */
public final class ClientState {
    private ClientState() {
    }

    /** True when the integrated server exists and is paused (singleplayer pause menu). */
    public static boolean serverPaused(Minecraft mc) {
        return mc.getSingleplayerServer() != null && mc.getSingleplayerServer().isPaused();
    }
}
