package crkcel.mcpForMinecraft.client.util;

import net.minecraft.client.Minecraft;

/** Read-only client state helpers shared by the services (formerly copy-pasted). */
public final class ClientState {
    private ClientState() {
    }

    /** Dimension id of the current client level, or "unknown" outside a world. */
    public static String dimensionId(Minecraft mc) {
        return mc.level == null ? "unknown" : mc.level.dimension().identifier().toString();
    }
}
