package crkcel.mcpForMinecraft.client.jobs;

import java.util.List;
import java.util.UUID;

public record UndoRecord(
        String jobId,
        String dimension,
        JobBounds bounds,
        List<UndoJournal.Entry> entries,
        List<BeSnapshot> beEntries,
        List<UUID> entityUuids,
        int placed,
        int skipped,
        boolean cancelled,
        boolean failed,
        long createdAt) {
    public UndoRecord {
        entries = List.copyOf(entries);
        beEntries = beEntries == null ? List.of() : List.copyOf(beEntries);
        entityUuids = entityUuids == null ? List.of() : List.copyOf(entityUuids);
    }

    public UndoRecord(
            String jobId,
            String dimension,
            JobBounds bounds,
            List<UndoJournal.Entry> entries,
            int placed,
            int skipped,
            boolean cancelled,
            boolean failed,
            long createdAt) {
        this(jobId, dimension, bounds, entries, List.of(), List.of(), placed, skipped, cancelled, failed, createdAt);
    }
}
