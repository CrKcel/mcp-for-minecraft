package crkcel.mcpForMinecraft.client.jobs;

import net.minecraft.core.BlockPos;
import net.minecraft.world.level.block.state.BlockState;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/** Records pre-edit block states for a single job so it can be rolled back. */
public final class UndoJournal {
    private static final int MAX_ENTRIES = 2_000_000;

    private final List<Entry> entries = new ArrayList<>();
    private final Set<Long> seen = new HashSet<>();

    public void begin() {
        entries.clear();
        seen.clear();
    }

    public void record(BlockPos pos, BlockState previous) {
        if (entries.size() >= MAX_ENTRIES || !seen.add(pos.asLong())) {
            return;
        }
        entries.add(new Entry(pos.immutable(), previous));
    }

    public boolean isEmpty() {
        return entries.isEmpty();
    }

    public int size() {
        return entries.size();
    }

    public List<Entry> entries() {
        return List.copyOf(entries);
    }

    public void clear() {
        entries.clear();
        seen.clear();
    }

    public record Entry(BlockPos pos, BlockState state) {
    }
}
