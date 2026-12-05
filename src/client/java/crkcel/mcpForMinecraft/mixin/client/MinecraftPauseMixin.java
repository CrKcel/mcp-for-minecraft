package crkcel.mcpForMinecraft.mixin.client;

import crkcel.mcpForMinecraft.client.util.PauseSuppression;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.Gui;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.Redirect;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/**
 * Keeps singleplayer ticking seamlessly while an MCP client is connected:
 * <ul>
 *     <li>Suppresses automatic pause-on-lost-focus without mutating user options.</li>
 *     <li>Prevents {@code PauseScreen} from freezing the integrated server and
 *         client tick loop (matching LAN-published behavior), without closing
 *         the player's screen.</li>
 * </ul>
 */
@Mixin(Minecraft.class)
public abstract class MinecraftPauseMixin {
    @Inject(method = "pauseIfInactive", at = @At("HEAD"), cancellable = true)
    private void mcpForMinecraft$suppressPauseOnLostFocus(CallbackInfo ci) {
        if (PauseSuppression.isActive()) {
            ci.cancel();
        }
    }

    @Redirect(
            method = "runTick",
            at = @At(value = "INVOKE", target = "Lnet/minecraft/client/gui/Gui;isPausing()Z"))
    private boolean mcpForMinecraft$keepTickingWhilePaused(Gui gui) {
        if (PauseSuppression.isActive()) {
            return false;
        }
        return gui.isPausing();
    }
}
