package crkcel.mcpForMinecraft.client.jobs;

import net.minecraft.core.BlockPos;
import net.minecraft.nbt.CompoundTag;

/** Previous block entity data captured before a job edits the position. */
public record BeSnapshot(BlockPos pos, CompoundTag nbt) {
}
