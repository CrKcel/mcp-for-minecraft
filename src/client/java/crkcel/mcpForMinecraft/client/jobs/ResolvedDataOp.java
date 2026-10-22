package crkcel.mcpForMinecraft.client.jobs;

import net.minecraft.core.BlockPos;
import net.minecraft.nbt.CompoundTag;

/** Block entity data applied after the target block has been placed. */
public record ResolvedDataOp(BlockPos pos, CompoundTag nbt) {
}
