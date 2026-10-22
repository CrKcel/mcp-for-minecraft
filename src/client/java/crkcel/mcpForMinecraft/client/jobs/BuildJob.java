package crkcel.mcpForMinecraft.client.jobs;

import net.minecraft.core.BlockPos;
import org.jetbrains.annotations.Nullable;

import java.util.List;
import java.util.UUID;

public record BuildJob(
        String id,
        String dimension,
        List<ResolvedOp> ops,
        List<ResolvedDataOp> dataOps,
        List<ResolvedEntityOp> entityOps,
        List<UUID> removeEntities,
        List<BeSnapshot> beRestores,
        boolean undo,
        @Nullable BlockPos origin,
        @Nullable JobBounds bounds,
        @Nullable JobSafety safety,
        long createdAt) {
    public BuildJob {
        ops = List.copyOf(ops);
        dataOps = dataOps == null ? List.of() : List.copyOf(dataOps);
        entityOps = entityOps == null ? List.of() : List.copyOf(entityOps);
        removeEntities = removeEntities == null ? List.of() : List.copyOf(removeEntities);
        beRestores = beRestores == null ? List.of() : List.copyOf(beRestores);
    }

    public BuildJob(
            String id,
            String dimension,
            List<ResolvedOp> ops,
            boolean undo,
            @Nullable BlockPos origin,
            @Nullable JobBounds bounds,
            @Nullable JobSafety safety,
            long createdAt) {
        this(id, dimension, ops, List.of(), List.of(), List.of(), List.of(), undo, origin, bounds, safety, createdAt);
    }

    public int totalUnits() {
        return ops.size() + dataOps.size() + entityOps.size() + removeEntities.size() + beRestores.size();
    }

    public int decorationUnits() {
        return dataOps.size() + entityOps.size() + removeEntities.size() + beRestores.size();
    }
}
