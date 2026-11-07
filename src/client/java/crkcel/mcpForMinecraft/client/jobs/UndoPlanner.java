package crkcel.mcpForMinecraft.client.jobs;

import net.minecraft.core.BlockPos;

import java.util.ArrayList;
import java.util.List;
import java.util.function.Predicate;

/**
 * Pure ordering rules for undo replays. Extracted from JobExecutor so the
 * ordering semantics are testable without a world: removals of newly placed
 * blocks go top-down (block entities first so signs/banners do not pop when
 * their support disappears), restores of old blocks go bottom-up.
 */
public final class UndoPlanner {
    private UndoPlanner() {
    }

    /**
     * Turns a journal's entries into the ordered op list for one undo replay.
     * {@code entityBlockNow} reports whether the block at the position currently
     * holds a block entity (live world lookup supplied by the caller).
     */
    public static List<ResolvedOp> plan(List<UndoJournal.Entry> entries, Predicate<BlockPos> entityBlockNow) {
        List<UndoJournal.Entry> ordered = new ArrayList<>(entries);
        ordered.sort((a, b) -> {
            boolean aRemove = a.state().isAir();
            boolean bRemove = b.state().isAir();
            if (aRemove != bRemove) {
                return aRemove ? -1 : 1;
            }
            if (aRemove) {
                int byY = Integer.compare(b.pos().getY(), a.pos().getY());
                if (byY != 0) {
                    return byY;
                }
                boolean aEntityBlock = entityBlockNow.test(a.pos());
                boolean bEntityBlock = entityBlockNow.test(b.pos());
                if (aEntityBlock != bEntityBlock) {
                    return aEntityBlock ? -1 : 1;
                }
            } else {
                int byY = Integer.compare(a.pos().getY(), b.pos().getY());
                if (byY != 0) {
                    return byY;
                }
            }
            int byX = Integer.compare(a.pos().getX(), b.pos().getX());
            return byX != 0 ? byX : Integer.compare(a.pos().getZ(), b.pos().getZ());
        });
        List<ResolvedOp> ops = new ArrayList<>(ordered.size());
        for (UndoJournal.Entry entry : ordered) {
            ops.add(new ResolvedOp(entry.pos(), entry.state()));
        }
        return ops;
    }
}
