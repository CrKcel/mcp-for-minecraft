package crkcel.mcpForMinecraft.client.camera;

import net.minecraft.world.phys.Vec3;

/** Shared state read by the camera mixin every frame. */
public final class FreecamController {
    private static volatile boolean active;
    private static volatile Vec3 position = Vec3.ZERO;
    private static volatile float yaw;
    private static volatile float pitch;

    private FreecamController() {
    }

    public static boolean isActive() {
        return active;
    }

    public static void setActive(boolean value) {
        active = value;
    }

    public static void setPose(Vec3 pos, float newYaw, float newPitch) {
        position = pos;
        yaw = newYaw;
        pitch = newPitch;
    }

    public static Vec3 position() {
        return position;
    }

    public static float yaw() {
        return yaw;
    }

    public static float pitch() {
        return pitch;
    }
}
