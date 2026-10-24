package crkcel.mcpForMinecraft.client.jobs;

import net.minecraft.core.BlockPos;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.world.level.block.state.BlockState;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/** Records pre-edit block states, block entity data and spawned entity ids. */
public final class UndoJournal {
    private static final int MAX_ENTRIES = 2_000_000;
    private static final int MAX_BE_ENTRIES = 50_000;

    private final List<Entry> entries = new ArrayList<>();
    private final Set<Long> seen = new HashSet<>();
    private final List<BeSnapshot> beEntries = new ArrayList<>();
    private final Set<Long> seenBe = new HashSet<>();
    private final List<UUID> entityUuids = new ArrayList<>();
    private boolean truncated;

    public void record(BlockPos pos, BlockState previous) {
        if (entries.size() >= MAX_ENTRIES || !seen.add(pos.asLong())) {
            if (entries.size() >= MAX_ENTRIES) {
                truncated = true;
            }
            return;
        }
        entries.add(new Entry(pos.immutable(), previous));
    }

    public void recordBe(BlockPos pos, CompoundTag previous) {
        if (beEntries.size() >= MAX_BE_ENTRIES || !seenBe.add(pos.asLong())) {
            if (beEntries.size() >= MAX_BE_ENTRIES) {
                truncated = true;
            }
            return;
        }
        beEntries.add(new BeSnapshot(pos.immutable(), previous.copy()));
    }

    /** True when entries were dropped because a journal limit was reached; the resulting undo record is incomplete. */
    public boolean isTruncated() {
        return truncated;
    }

    public void recordEntity(UUID uuid) {
        if (uuid != null) {
            entityUuids.add(uuid);
        }
    }

    public boolean isEmpty() {
        return entries.isEmpty() && beEntries.isEmpty() && entityUuids.isEmpty();
    }

    public int size() {
        return entries.size();
    }

    public List<Entry> entries() {
        return List.copyOf(entries);
    }

    public List<BeSnapshot> beEntries() {
        return List.copyOf(beEntries);
    }

    public List<UUID> entityUuids() {
        return List.copyOf(entityUuids);
    }

    public record Entry(BlockPos pos, BlockState state) {
    }
}
