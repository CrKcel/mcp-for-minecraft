package crkcel.mcpForMinecraft.client.survival.task;

import net.minecraft.client.KeyMapping;
import net.minecraft.client.Minecraft;

/**
 * Synthetic key state; re-asserted every tick because focus loss clears it.
 * Formerly the inner Keys class of SurvivalService.
 */
public final class MovementKeys {
    private boolean forward;
    private boolean back;
    private boolean left;
    private boolean right;
    private boolean jump;
    private boolean sneak;
    private boolean sprint;

    public void apply(
            Minecraft mc,
            boolean forward,
            boolean back,
            boolean left,
            boolean right,
            boolean jump,
            boolean sneak,
            boolean sprint) {
        this.forward = forward;
        this.back = back;
        this.left = left;
        this.right = right;
        this.jump = jump;
        this.sneak = sneak;
        this.sprint = sprint;
        if (mc.options != null) {
            set(mc.options.keyUp, forward);
            set(mc.options.keyDown, back);
            set(mc.options.keyLeft, left);
            set(mc.options.keyRight, right);
            set(mc.options.keyJump, jump);
            set(mc.options.keyShift, sneak);
            set(mc.options.keySprint, sprint);
        }
        if (mc.player != null) {
            mc.player.setSprinting(sprint && forward);
        }
    }

    public void holdUse(Minecraft mc, boolean down) {
        if (mc.options != null) {
            set(mc.options.keyUse, down);
        }
    }

    public void release(Minecraft mc) {
        apply(mc, false, false, false, false, false, false, false);
        if (mc.options != null) {
            set(mc.options.keyUse, false);
        }
    }

    private static void set(KeyMapping key, boolean down) {
        if (key.isDown() != down) {
            key.setDown(down);
        }
    }
}
