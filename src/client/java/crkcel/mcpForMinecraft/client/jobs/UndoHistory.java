package crkcel.mcpForMinecraft.client.jobs;

import java.util.ArrayDeque;
import java.util.Deque;
import java.util.Iterator;

/** Bounded stack of undoable jobs, newest last. */
public final class UndoHistory {
    public static final int MAX_DEPTH = 10;
    public static final int MAX_TOTAL_ENTRIES = 2_000_000;

    private final Deque<UndoRecord> stack = new ArrayDeque<>();
    private int totalEntries;

    /** Each block-entity snapshot carries a full NBT copy, so it is counted heavier than a plain block entry. */
    private static int weightOf(UndoRecord record) {
        return record.entries().size() + record.beEntries().size() * 16;
    }

    public void push(UndoRecord record) {
        stack.addLast(record);
        totalEntries += weightOf(record);
        trim();
    }

    public UndoRecord peek() {
        return stack.peekLast();
    }

    public boolean removeIdentity(UndoRecord record) {
        if (record == null) {
            return false;
        }
        if (stack.peekLast() == record) {
            stack.removeLast();
            totalEntries -= weightOf(record);
            return true;
        }
        Iterator<UndoRecord> iterator = stack.iterator();
        while (iterator.hasNext()) {
            if (iterator.next() == record) {
                iterator.remove();
                totalEntries -= weightOf(record);
                return true;
            }
        }
        return false;
    }

    public int depth() {
        return stack.size();
    }

    public boolean isEmpty() {
        return stack.isEmpty();
    }

    public void clear() {
        stack.clear();
        totalEntries = 0;
    }

    private void trim() {
        while (stack.size() > 1 && (stack.size() > MAX_DEPTH || totalEntries > MAX_TOTAL_ENTRIES)) {
            UndoRecord oldest = stack.removeFirst();
            totalEntries -= weightOf(oldest);
        }
    }
}
