package crkcel.mcpForMinecraft.client.survival.task;

import net.minecraft.client.KeyMapping;
import net.minecraft.client.Minecraft;

/**
 * Synthetic key state; re-asserted every tick because focus loss clears it.
 * Formerly the inner Keys class of SurvivalService.
 */
public final class MovementKeys {
    public void apply(
            Minecraft mc,
            boolean forward,
            boolean back,
            boolean left,
            boolean right,
            boolean jump,
            boolean sneak,
            boolean sprint) {
        set(mc.options.keyUp, forward);
        set(mc.options.keyDown, back);
        set(mc.options.keyLeft, left);
        set(mc.options.keyRight, right);
        set(mc.options.keyJump, jump);
        set(mc.options.keyShift, sneak);
        set(mc.options.keySprint, sprint);
        if (mc.player != null) {
            mc.player.setSprinting(sprint && forward);
        }
    }

    public void holdUse(Minecraft mc, boolean down) {
        set(mc.options.keyUse, down);
    }

    public void release(Minecraft mc) {
        apply(mc, false, false, false, false, false, false, false);
        set(mc.options.keyUse, false);
    }

    private static void set(KeyMapping key, boolean down) {
        if (key.isDown() != down) {
            key.setDown(down);
        }
    }
}
