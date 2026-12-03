package crkcel.mcpForMinecraft.client.jobs;

import net.minecraft.core.BlockPos;
import net.minecraft.world.phys.Vec3;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class EntitySpawnUtilTest {
    private static ResolvedEntityOp op(String typeId) {
        return new ResolvedEntityOp(typeId, null, new BlockPos(3, 4, 5), 0f, 0f, null, null);
    }

    @Test
    void armorStandsAnchorToTheBlockFloor() {
        Vec3 position = EntitySpawnUtil.spawnPosition(op("minecraft:armor_stand"));
        assertEquals(3.5, position.x);
        assertEquals(4.0, position.y);
        assertEquals(5.5, position.z);
    }

    @Test
    void otherDecorationsAnchorToTheBlockCenter() {
        for (String type : new String[]{
                "minecraft:item_frame", "minecraft:glow_item_frame",
                "minecraft:painting", "minecraft:leash_knot"}) {
            Vec3 position = EntitySpawnUtil.spawnPosition(op(type));
            assertEquals(3.5, position.x, type);
            assertEquals(4.5, position.y, type);
            assertEquals(5.5, position.z, type);
        }
    }

    @Test
    void onlyItemFramesUseTheLegacyFacingByte() {
        assertTrue(EntitySpawnUtil.usesLegacyFacing("minecraft:item_frame"));
        assertTrue(EntitySpawnUtil.usesLegacyFacing("minecraft:glow_item_frame"));
        assertFalse(EntitySpawnUtil.usesLegacyFacing("minecraft:painting"));
        assertFalse(EntitySpawnUtil.usesLegacyFacing("minecraft:armor_stand"));
        assertFalse(EntitySpawnUtil.usesLegacyFacing(null));
    }
}
