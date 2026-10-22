package crkcel.mcpForMinecraft.client.jobs;

import net.minecraft.core.BlockPos;
import org.jetbrains.annotations.Nullable;

import java.util.List;

public record BuildJob(
        String id,
        List<ResolvedOp> ops,
        boolean undo,
        @Nullable BlockPos origin,
        @Nullable JobBounds bounds,
        @Nullable JobSafety safety,
        long createdAt) {
    public BuildJob {
        ops = List.copyOf(ops);
    }
}
