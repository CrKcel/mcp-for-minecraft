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
        boolean truncated,
        long createdAt) {
    public UndoRecord {
        entries = List.copyOf(entries);
        beEntries = beEntries == null ? List.of() : List.copyOf(beEntries);
        entityUuids = entityUuids == null ? List.of() : List.copyOf(entityUuids);
    }

}
