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
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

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

    /**
     * Vanilla pulls third-person cameras back when blocks obstruct the view.
     * Disable that ray-trace so the freecam renders from its requested pose even
     * when it is inside or behind the build.
     */
    @Inject(method = "getMaxZoom", at = @At("HEAD"), cancellable = true)
    private void mcpForMinecraft$disableFreecamCollision(float distance, CallbackInfoReturnable<Float> cir) {
        if (FreecamController.isActive()) {
            cir.setReturnValue(0.0F);
        }
    }

    /** Blocks any residual positional nudge (collision/sleep offsets) while the freecam owns the pose. */
    @Inject(method = "move", at = @At("HEAD"), cancellable = true)
    private void mcpForMinecraft$freezeFreecamPose(float dy, float dx, float dz, CallbackInfo ci) {
        if (FreecamController.isActive()) {
            ci.cancel();
        }
    }
}
