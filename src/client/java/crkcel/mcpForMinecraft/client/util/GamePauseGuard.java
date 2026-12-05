package crkcel.mcpForMinecraft.client.util;

import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.screens.Screen;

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
    private Screen suppressedScreen;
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
            suppressedScreen = mc.gui.screen();
            mc.gui.setScreen(null);
        }
    }

    /**
     * Acquire that pairs with release through try-with-resources, so a missed
     * release cannot wedge pause suppression. Use for new call sites; the raw
     * acquire/release pair remains for existing code paths.
     */
    public PauseHandle hold() {
        acquire();
        return new PauseHandle(this);
    }

    /** A single pause-guard hold; closing releases it exactly once. */
    public record PauseHandle(GamePauseGuard guard) implements AutoCloseable {
        @Override
        public void close() {
            guard.release();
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

    /**
     * Releases the hold without restoring a screen the guard had to close. Used by
     * explicit client-sync requests: the caller wants the pause menu to stay closed
     * so the game keeps ticking and the view refreshes; restoring it would re-pause
     * the server immediately and make screenshots stale again. The pause-on-lost-focus
     * option is still restored after the linger period.
     */
    public void releaseWithoutRestore() {
        if (holds == 0) {
            return;
        }
        holds--;
        if (holds == 0) {
            suppressedScreen = null;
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
        if (suppressedScreen != null) {
            Screen screen = suppressedScreen;
            suppressedScreen = null;
            if (mc.gui.screen() == null) {
                // Bring back the screen the guard had to close (usually the
                // pause menu); never overwrite a screen the user opened since.
                mc.gui.setScreen(screen);
            }
        }
    }
}
