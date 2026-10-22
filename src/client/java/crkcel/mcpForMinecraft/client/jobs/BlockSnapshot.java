package crkcel.mcpForMinecraft.client.jobs;

import net.minecraft.core.BlockPos;
import net.minecraft.world.level.block.state.BlockState;

/** Previous block state captured on the server before a job edits the position. */
public record BlockSnapshot(BlockPos pos, BlockState state) {
}
