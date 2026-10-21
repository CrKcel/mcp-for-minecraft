package crkcel.mcpForMinecraft.client.util;

import net.minecraft.client.Minecraft;

/**
 * Keeps the integrated server running while MCP work is in progress, even if the
 * game window is unfocused. The user's pause-on-lost-focus setting is restored
 * after a short linger so the client can receive the final block updates.
 */
public final class GamePauseGuard {
    private static final int LINGER_TICKS = 40;

    private final Minecraft mc;
    private int holds;
    private boolean suppressed;
    private boolean originalPauseOnLostFocus;
    private long ticks;
    private long releaseAt;

    public GamePauseGuard(Minecraft mc) {
        this.mc = mc;
    }

    public void acquire() {
        if (holds++ > 0) {
            return;
        }
        if (suppressed) {
            releaseAt = Long.MAX_VALUE;
            return;
        }
        suppressed = true;
        originalPauseOnLostFocus = mc.options.pauseOnLostFocus;
        mc.options.pauseOnLostFocus = false;
        if (mc.isPaused() && mc.gui.screen() != null) {
            mc.gui.setScreen(null);
        }
    }

    public void release() {
        if (holds == 0) {
            return;
        }
        holds--;
        if (holds == 0) {
            releaseAt = ticks + LINGER_TICKS;
        }
    }

    public void tick() {
        ticks++;
        if (suppressed && holds == 0 && ticks >= releaseAt) {
            restore();
        }
    }

    public void forceRelease() {
        holds = 0;
        if (suppressed) {
            restore();
        }
    }

    public boolean isSuppressed() {
        return suppressed;
    }

    public boolean currentPauseOnLostFocus() {
        return mc.options.pauseOnLostFocus;
    }

    private void restore() {
        mc.options.pauseOnLostFocus = originalPauseOnLostFocus;
        suppressed = false;
    }
}
