package crkcel.mcpForMinecraft.mixin.client;

import crkcel.mcpForMinecraft.client.camera.FreecamController;
import crkcel.mcpForMinecraft.client.camera.GlobalSettingsAccess;
import net.minecraft.client.DeltaTracker;
import net.minecraft.client.Minecraft;
import net.minecraft.client.TextureFilteringMethod;
import net.minecraft.client.renderer.GameRenderer;
import net.minecraft.client.renderer.GlobalSettingsUniform;
import net.minecraft.client.renderer.state.GameRenderState;
import net.minecraft.client.renderer.state.OptionsRenderState;
import net.minecraft.client.renderer.state.WindowRenderState;
import net.minecraft.client.renderer.state.level.CameraRenderState;
import org.joml.Matrix4fc;
import org.spongepowered.asm.mixin.Final;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/** Keeps the first-person hand out of freecam screenshots and feeds the freecam pose to the global uniforms. */
@Mixin(GameRenderer.class)
public abstract class GameRendererMixin implements GlobalSettingsAccess {
    @Shadow
    @Final
    private Minecraft minecraft;

    @Shadow
    @Final
    private GlobalSettingsUniform globalSettingsUniform;

    @Shadow
    public abstract GameRenderState gameRenderState();

    @Inject(method = "renderItemInHand", at = @At("HEAD"), cancellable = true)
    private void mcpForMinecraft$hideHandInFreecam(CameraRenderState cameraState, float deltaPartialTick, Matrix4fc modelViewMatrix, CallbackInfo ci) {
        if (FreecamController.isActive()) {
            ci.cancel();
        }
    }

    /**
     * ScreenshotService renders level frames without GameRenderer.render(), which normally
     * uploads the camera world position to the chunk shader. Without this refresh the
     * freecam rotation is applied but the world is still translated from the player.
     */
    @Override
    public void mcpForMinecraft$updateGlobalSettings(DeltaTracker deltaTracker) {
        GameRenderState state = gameRenderState();
        WindowRenderState window = state.windowRenderState;
        OptionsRenderState options = state.optionsRenderState;
        CameraRenderState camera = state.levelRenderState.cameraRenderState;
        globalSettingsUniform.update(
                window.width,
                window.height,
                options.glintStrength,
                minecraft.level != null ? minecraft.level.getGameTime() : 0L,
                deltaTracker,
                options.menuBackgroundBlurriness,
                camera.pos,
                options.textureFiltering == TextureFilteringMethod.RGSS);
    }
}
