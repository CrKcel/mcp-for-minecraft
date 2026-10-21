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

    /**
     * Applies the detached pose before the cull frustum is prepared. Injecting at
     * the end of update() would leave that frustum built from the player's view,
     * so chunks surrounding the freecam would be culled away.
     */
    @Inject(
            method = "update",
            at = @At(
                    value = "INVOKE",
                    target = "Lnet/minecraft/client/Camera;getViewRotationMatrix(Lorg/joml/Matrix4f;)Lorg/joml/Matrix4f;",
                    shift = At.Shift.BEFORE))
    private void mcpForMinecraft$applyFreecamBeforeCullFrustum(DeltaTracker deltaTracker, CallbackInfo ci) {
        if (FreecamController.isActive()) {
            setPosition(FreecamController.position());
            setRotation(FreecamController.yaw(), FreecamController.pitch());
        }
    }
}
