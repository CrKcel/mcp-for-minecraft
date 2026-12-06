package crkcel.mcpForMinecraft.client.survival.container;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.BiPredicate;

/**
 * Pure transfer planning: chooses source stacks, allocates them into target
 * slots (merge first, then empty), caps the amount to the click budget and
 * reports result slots it refused to touch. The task executes the resulting
 * moves with one container click per tick.
 */
public final class TransferPlanner {
    public enum Direction {
        DEPOSIT,
        WITHDRAW,
        EXPLICIT
    }

    public record SlotView(int slot, String item, int count, int maxStack, boolean playerSide, boolean result) {
        public boolean empty() {
            return item == null || count <= 0;
        }

        public int space() {
            if (empty()) {
                return maxStack;
            }
            return Math.max(0, maxStack - count);
        }
    }

    public record Allocation(int slot, int amount) {
    }

    public record Move(int sourceSlot, String item, int amount, List<Allocation> allocations) {
    }

    public record Skip(int slot, String reason) {
    }

    public record Plan(Direction direction, List<Move> moves, List<Skip> skipped, int requested,
            int planned, int estimatedClicks, boolean capped, boolean noItems, boolean noSpace) {
    }

    private TransferPlanner() {
    }

    /**
     * @param compatible whether two stacks may merge (callers pass
     *                   {@code ItemStack.isSameItemSameComponents} semantics)
     */
    public static Plan plan(List<SlotView> slots, Direction direction, List<Integer> fromSlots,
            List<Integer> toSlots, String item, Integer count, int maxClicks,
            BiPredicate<SlotView, SlotView> compatible) {
        List<SlotView> sources = sources(slots, direction, fromSlots);
        List<SlotView> targets = targets(slots, direction, fromSlots, toSlots);
        List<Skip> skipped = new ArrayList<>();
        if (direction != Direction.EXPLICIT && fromSlots == null) {
            for (SlotView view : slots) {
                if (view.result()) {
                    skipped.add(new Skip(view.slot(), "result_slot"));
                }
            }
        }
        List<SlotView> matching = new ArrayList<>();
        int available = 0;
        for (SlotView source : sources) {
            if (source.empty()) {
                continue;
            }
            if (item != null && !item.equals(source.item())) {
                continue;
            }
            matching.add(source);
            available += source.count();
        }
        int requested = count == null ? available : Math.min(count, available);
        boolean capped = false;
        int clickCap = Math.max(1, maxClicks - 2);
        if (requested > clickCap) {
            requested = clickCap;
            capped = true;
        }
        if (requested <= 0 || matching.isEmpty()) {
            return new Plan(direction, List.of(), skipped, 0, 0, 0, capped, true, false);
        }

        Map<Integer, Integer> capacity = new LinkedHashMap<>();
        for (SlotView target : targets) {
            int space = target.space();
            if (space > 0) {
                capacity.put(target.slot(), space);
            }
        }

        List<Move> moves = new ArrayList<>();
        int planned = 0;
        int estimate = 0;
        for (SlotView source : matching) {
            if (planned >= requested) {
                break;
            }
            int moveAmount = Math.min(source.count(), requested - planned);
            List<Allocation> allocations = new ArrayList<>();
            int remaining = moveAmount;
            // Merge into compatible non-empty stacks first.
            for (Map.Entry<Integer, Integer> entry : capacity.entrySet()) {
                if (remaining <= 0) {
                    break;
                }
                SlotView target = bySlot(targets, entry.getKey());
                if (target == null || target.empty() || !target.item().equals(source.item())) {
                    continue;
                }
                if (!compatible.test(source, target)) {
                    continue;
                }
                int amount = Math.min(remaining, entry.getValue());
                if (amount <= 0) {
                    continue;
                }
                allocations.add(new Allocation(target.slot(), amount));
                entry.setValue(entry.getValue() - amount);
                remaining -= amount;
            }
            // Then fill empty slots.
            for (Map.Entry<Integer, Integer> entry : capacity.entrySet()) {
                if (remaining <= 0) {
                    break;
                }
                SlotView target = bySlot(targets, entry.getKey());
                if (target == null || !target.empty()) {
                    continue;
                }
                int amount = Math.min(remaining, entry.getValue());
                if (amount <= 0) {
                    continue;
                }
                allocations.add(new Allocation(target.slot(), amount));
                entry.setValue(entry.getValue() - amount);
                remaining -= amount;
            }
            if (allocations.isEmpty()) {
                break;
            }
            int moved = moveAmount - remaining;
            moves.add(new Move(source.slot(), source.item(), moved, allocations));
            planned += moved;
            estimate += estimateClicks(source.count(), moved);
        }
        return new Plan(direction, moves, skipped, requested, planned,
                estimate, capped, false, planned < requested);
    }

    /** Conservative click estimate for one move (pickup + placements + remainder return). */
    static int estimateClicks(int sourceCount, int moved) {
        return 1 + moved + (moved < sourceCount ? 1 : 0);
    }

    /** Serializes the plan for dryRun responses without exposing task internals. */
    public static JsonObject describe(Plan plan) {
        JsonObject json = new JsonObject();
        json.addProperty("requested", plan.requested());
        json.addProperty("planned", plan.planned());
        json.addProperty("estimatedClicks", plan.estimatedClicks());
        json.addProperty("capped", plan.capped());
        json.addProperty("noItems", plan.noItems());
        json.addProperty("noSpace", plan.noSpace());
        json.add("moves", movesJson(plan));
        JsonArray skipped = new JsonArray();
        for (Skip skip : plan.skipped()) {
            JsonObject entry = new JsonObject();
            entry.addProperty("slot", skip.slot());
            entry.addProperty("reason", skip.reason());
            skipped.add(entry);
        }
        json.add("skipped", skipped);
        return json;
    }

    private static JsonArray movesJson(Plan plan) {
        JsonArray moves = new JsonArray();
        for (Move move : plan.moves()) {
            moves.add(moveJson(move));
        }
        return moves;
    }

    private static JsonObject moveJson(Move move) {
        JsonObject entry = new JsonObject();
        entry.addProperty("item", move.item());
        entry.addProperty("count", move.amount());
        entry.addProperty("from", move.sourceSlot());
        JsonArray to = new JsonArray();
        for (Allocation allocation : move.allocations()) {
            JsonObject target = new JsonObject();
            target.addProperty("slot", allocation.slot());
            target.addProperty("count", allocation.amount());
            to.add(target);
        }
        entry.add("to", to);
        return entry;
    }

    private static List<SlotView> sources(List<SlotView> slots, Direction direction, List<Integer> fromSlots) {
        if (direction == Direction.EXPLICIT) {
            return pick(slots, fromSlots);
        }
        List<SlotView> result = new ArrayList<>();
        for (SlotView view : slots) {
            if (view.result()) {
                continue;
            }
            if (direction == Direction.DEPOSIT && view.playerSide()) {
                result.add(view);
            }
            if (direction == Direction.WITHDRAW && !view.playerSide()) {
                result.add(view);
            }
        }
        return result;
    }

    private static List<SlotView> targets(List<SlotView> slots, Direction direction, List<Integer> fromSlots,
            List<Integer> toSlots) {
        if (toSlots != null) {
            return pick(slots, toSlots);
        }
        List<SlotView> result = new ArrayList<>();
        if (direction == Direction.EXPLICIT) {
            boolean anyPlayer = false;
            boolean anyContainer = false;
            for (SlotView view : pick(slots, fromSlots)) {
                if (view.playerSide()) {
                    anyPlayer = true;
                } else {
                    anyContainer = true;
                }
            }
            for (SlotView view : slots) {
                if (view.result()) {
                    continue;
                }
                if ((anyPlayer && !view.playerSide()) || (anyContainer && view.playerSide())) {
                    result.add(view);
                }
            }
            return result;
        }
        for (SlotView view : slots) {
            if (view.result()) {
                continue;
            }
            if (direction == Direction.DEPOSIT && !view.playerSide()) {
                result.add(view);
            }
            if (direction == Direction.WITHDRAW && view.playerSide()) {
                result.add(view);
            }
        }
        return result;
    }

    private static List<SlotView> pick(List<SlotView> slots, List<Integer> indices) {
        List<SlotView> result = new ArrayList<>();
        if (indices == null) {
            return result;
        }
        for (int index : indices) {
            for (SlotView view : slots) {
                if (view.slot() == index) {
                    result.add(view);
                    break;
                }
            }
        }
        return result;
    }

    private static SlotView bySlot(List<SlotView> slots, int slot) {
        for (SlotView view : slots) {
            if (view.slot() == slot) {
                return view;
            }
        }
        return null;
    }
}
