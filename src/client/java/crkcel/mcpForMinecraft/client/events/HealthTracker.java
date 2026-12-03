package crkcel.mcpForMinecraft.client.events;

/**
 * Pure tick-snapshot diff for player vitals: health/absorption changes, hurt
 * detection (effective-health drop or a fresh hurt animation) and one-shot
 * death. A baseline rebuild (first sample, respawn) never fabricates hurt or
 * death events. No Minecraft types — unit-testable directly.
 */
public final class HealthTracker {
    public record Snapshot(float health, float maxHealth, float absorption, int hurtTime, boolean dead) {
    }

    public record Transition(boolean healthChanged, boolean hurt, boolean death, float amount) {
        public boolean any() {
            return healthChanged || hurt || death;
        }
    }

    private static final Transition NONE = new Transition(false, false, false, 0f);

    private Snapshot previous;

    public void reset() {
        previous = null;
    }

    public Transition update(Snapshot current) {
        Snapshot last = previous;
        previous = current;
        if (last == null) {
            return NONE;
        }
        // A respawn (dead -> alive) rebuilds the baseline instead of fabricating events.
        if (last.dead() && !current.dead()) {
            return NONE;
        }
        boolean healthChanged = Float.compare(last.health(), current.health()) != 0
                || Float.compare(last.maxHealth(), current.maxHealth()) != 0
                || Float.compare(last.absorption(), current.absorption()) != 0;
        float effectiveDrop = (last.health() + last.absorption()) - (current.health() + current.absorption());
        boolean hurt = effectiveDrop > 1e-4f || (last.hurtTime() == 0 && current.hurtTime() > 0);
        boolean death = current.dead() && !last.dead();
        return new Transition(healthChanged, hurt, death, Math.max(0f, effectiveDrop));
    }
}
