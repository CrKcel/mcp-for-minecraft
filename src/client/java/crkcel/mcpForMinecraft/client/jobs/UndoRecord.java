package crkcel.mcpForMinecraft.client.jobs;

import java.util.List;

public record UndoRecord(
        String jobId,
        String dimension,
        JobBounds bounds,
        List<UndoJournal.Entry> entries,
        int placed,
        int skipped,
        boolean cancelled,
        boolean failed,
        long createdAt) {
}
