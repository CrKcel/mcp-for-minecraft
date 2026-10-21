package crkcel.mcpForMinecraft.client.camera;

import net.minecraft.client.DeltaTracker;

/** Exposes the per-frame global uniform refresh normally done by GameRenderer.render(). */
public interface GlobalSettingsAccess {
    void mcpForMinecraft$updateGlobalSettings(DeltaTracker deltaTracker);
}
