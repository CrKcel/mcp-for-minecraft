package crkcel.mcpForMinecraft.mixin.client;

import crkcel.mcpForMinecraft.client.camera.FreecamController;
import net.minecraft.client.Camera;
import net.minecraft.client.DeltaTracker;
import net.minecraft.world.phys.Vec3;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/** Overrides the render camera pose without touching the player. */
@Mixin(Camera.class)
public abstract class CameraMixin {
    @Shadow
    protected abstract void setPosition(Vec3 position);

    @Shadow
    protected abstract void setRotation(float yaw, float pitch);

    @Inject(method = "update", at = @At("TAIL"))
    private void mcpForMinecraft$applyFreecam(DeltaTracker deltaTracker, CallbackInfo ci) {
        if (FreecamController.isActive()) {
            setPosition(FreecamController.position());
            setRotation(FreecamController.yaw(), FreecamController.pitch());
        }
    }
}
