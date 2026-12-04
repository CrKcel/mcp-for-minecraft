package crkcel.mcpForMinecraft.client.survival.equipment;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class EquipmentScoringTest {
    @Test
    void betterArmorScoresHigher() {
        double leather = EquipmentScoring.armorScore(1, 0, 1);
        double iron = EquipmentScoring.armorScore(2, 0, 1);
        double diamond = EquipmentScoring.armorScore(3, 2, 1);
        assertTrue(iron > leather);
        assertTrue(diamond > iron);
    }

    @Test
    void damagedArmorScoresLower() {
        double fresh = EquipmentScoring.armorScore(3, 2, 1);
        double damaged = EquipmentScoring.armorScore(3, 2, 0.5);
        assertTrue(fresh > damaged);
    }

    @Test
    void correctToolsBeatIncorrectOnes() {
        double wooden = EquipmentScoring.toolScore(true, 2, 1);
        double iron = EquipmentScoring.toolScore(true, 6, 1);
        double diamond = EquipmentScoring.toolScore(true, 8, 1);
        double sword = EquipmentScoring.toolScore(false, 1.5, 1);
        assertTrue(iron > wooden);
        assertTrue(diamond > iron);
        assertTrue(diamond > sword);
    }

    @Test
    void strongerWeaponsScoreHigher() {
        double stone = EquipmentScoring.weaponScore(5, 1.6, 1);
        double iron = EquipmentScoring.weaponScore(6, 1.6, 1);
        double diamond = EquipmentScoring.weaponScore(7, 1.6, 1);
        assertTrue(iron > stone);
        assertTrue(diamond > iron);
        assertEquals(Double.NEGATIVE_INFINITY, EquipmentScoring.weaponScore(0, 1, 1));
    }
}
