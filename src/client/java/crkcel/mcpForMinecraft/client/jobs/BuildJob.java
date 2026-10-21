package crkcel.mcpForMinecraft.client.jobs;

import java.util.List;

public final class BuildJob {
    public final String id;
    public final List<ResolvedOp> ops;
    public final boolean undo;

    public BuildJob(String id, List<ResolvedOp> ops, boolean undo) {
        this.id = id;
        this.ops = List.copyOf(ops);
        this.undo = undo;
    }
}
