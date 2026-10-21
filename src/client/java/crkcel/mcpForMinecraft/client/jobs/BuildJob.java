package crkcel.mcpForMinecraft.client.jobs;

import net.minecraft.core.BlockPos;
import org.jetbrains.annotations.Nullable;

import java.util.List;

public final class BuildJob {
    public final String id;
    public final List<ResolvedOp> ops;
    public final boolean undo;
    public final @Nullable BlockPos origin;
    public final @Nullable JobBounds bounds;
    public final @Nullable JobSafety safety;
    public final long createdAt;

    public BuildJob(
            String id,
            List<ResolvedOp> ops,
            boolean undo,
            @Nullable BlockPos origin,
            @Nullable JobBounds bounds,
            @Nullable JobSafety safety,
            long createdAt) {
        this.id = id;
        this.ops = List.copyOf(ops);
        this.undo = undo;
        this.origin = origin;
        this.bounds = bounds;
        this.safety = safety;
        this.createdAt = createdAt;
    }
}
