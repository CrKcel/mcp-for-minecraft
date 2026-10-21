package crkcel.mcpForMinecraft.client.jobs;

import net.minecraft.core.BlockPos;
import net.minecraft.world.level.block.state.BlockState;

public record ResolvedOp(BlockPos pos, BlockState state) {
}
