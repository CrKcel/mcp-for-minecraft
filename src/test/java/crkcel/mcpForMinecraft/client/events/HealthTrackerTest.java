package crkcel.mcpForMinecraft.client.events;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class HealthTrackerTest {
    @SuppressWarnings("SameParameterValue")
    private static HealthTracker.Snapshot snapshot(float health, float maxHealth, float absorption, int hurtTime, boolean dead) {
        return new HealthTracker.Snapshot(health, maxHealth, absorption, hurtTime, dead);
    }

    @Test
    void initialSampleIsSilent() {
        HealthTracker tracker = new HealthTracker();
        HealthTracker.Transition transition = tracker.update(snapshot(20, 20, 0, 0, false));
        assertFalse(transition.any());
    }

    @Test
    void damageProducesHealthAndHurt() {
        HealthTracker tracker = new HealthTracker();
        tracker.update(snapshot(20, 20, 0, 0, false));
        HealthTracker.Transition transition = tracker.update(snapshot(15, 20, 0, 10, false));
        assertTrue(transition.healthChanged());
        assertTrue(transition.hurt());
        assertFalse(transition.death());
        assertEquals(5f, transition.amount(), 1e-4f);
    }

    @Test
    void healingOnlyProducesHealthChange() {
        HealthTracker tracker = new HealthTracker();
        tracker.update(snapshot(10, 20, 0, 0, false));
        HealthTracker.Transition transition = tracker.update(snapshot(15, 20, 0, 0, false));
        assertTrue(transition.healthChanged());
        assertFalse(transition.hurt());
        assertEquals(0f, transition.amount(), 1e-4f);
    }

    @Test
    void absorptionLossCountsAsHurt() {
        HealthTracker tracker = new HealthTracker();
        tracker.update(snapshot(20, 20, 4, 0, false));
        HealthTracker.Transition transition = tracker.update(snapshot(20, 20, 1, 8, false));
        assertTrue(transition.healthChanged());
        assertTrue(transition.hurt());
        assertEquals(3f, transition.amount(), 1e-4f);
    }

    @Test
    void hurtTimeRisingAloneProducesZeroAmountHurt() {
        HealthTracker tracker = new HealthTracker();
        tracker.update(snapshot(20, 20, 0, 0, false));
        HealthTracker.Transition transition = tracker.update(snapshot(20, 20, 0, 6, false));
        assertFalse(transition.healthChanged());
        assertTrue(transition.hurt());
        assertEquals(0f, transition.amount(), 1e-4f);
    }

    @Test
    void deathFiresOnce() {
        HealthTracker tracker = new HealthTracker();
        tracker.update(snapshot(5, 20, 0, 0, false));
        HealthTracker.Transition dying = tracker.update(snapshot(0, 20, 0, 5, true));
        assertTrue(dying.death());
        HealthTracker.Transition stillDead = tracker.update(snapshot(0, 20, 0, 5, true));
        assertFalse(stillDead.death());
    }

    @Test
    void respawnRebuildsBaseline() {
        HealthTracker tracker = new HealthTracker();
        tracker.update(snapshot(0, 20, 0, 0, true));
        HealthTracker.Transition respawned = tracker.update(snapshot(20, 20, 0, 0, false));
        assertFalse(respawned.any());
    }

    @Test
    void resetSilencesNextSample() {
        HealthTracker tracker = new HealthTracker();
        tracker.update(snapshot(20, 20, 0, 0, false));
        tracker.reset();
        HealthTracker.Transition transition = tracker.update(snapshot(3, 20, 0, 9, false));
        assertFalse(transition.any());
    }
}
