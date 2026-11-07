package crkcel.mcpForMinecraft.client.jobs;

import net.minecraft.core.BlockPos;
import net.minecraft.world.phys.Vec3;

/**
 * Entity spawn NBT conventions shared by the litematic exporter (file) and the
 * direct-world strategy (live spawn): where an entity anchors inside its block
 * and which legacy Facing bytes vanilla still expects.
 */
public final class EntitySpawnUtil {
    private EntitySpawnUtil() {
    }

    /** Spawn position: armor stands stand on the block, everything else centers in it. */
    public static Vec3 spawnPosition(ResolvedEntityOp op) {
        BlockPos pos = op.pos();
        if ("minecraft:armor_stand".equals(op.typeId())) {
            return new Vec3(pos.getX() + 0.5, pos.getY(), pos.getZ() + 0.5);
        }
        return new Vec3(pos.getX() + 0.5, pos.getY() + 0.5, pos.getZ() + 0.5);
    }

    /** True when the entity type stores a legacy 3D-direction Facing byte (item frames). */
    public static boolean usesLegacyFacing(String typeId) {
        return "minecraft:item_frame".equals(typeId) || "minecraft:glow_item_frame".equals(typeId);
    }
}
