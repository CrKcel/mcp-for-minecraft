package crkcel.mcpForMinecraft.client.jobs;

import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.world.entity.EntityType;
import org.jetbrains.annotations.Nullable;

/** Decoration entity anchored to a block; id/Pos/Rotation are injected at spawn time. */
public record ResolvedEntityOp(
        String typeId,
        EntityType<?> type,
        BlockPos pos,
        float yaw,
        float pitch,
        @Nullable Direction facing,
        CompoundTag nbt) {
}
