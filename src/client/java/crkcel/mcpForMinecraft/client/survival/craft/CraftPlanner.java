package crkcel.mcpForMinecraft.client.survival.craft;

import java.util.List;

/**
 * Pure crafting decisions: which candidate wins for an item request, how many
 * batches a target count needs, and whether the recipe needs a 3×3 table.
 */
public final class CraftPlanner {
    private CraftPlanner() {
    }

    /** A recipe candidate reduced to the fields the choice depends on. */
    public record Choice(int displayId, String outputItem, int outputCount,
            boolean craftable, boolean unlocked, boolean inventoryStation) {
    }

    /**
     * Picks the best candidate for an output item: unlocked and currently
     * craftable first, then 2×2 inventory recipes, then the lowest display id.
     * Returns null when nothing produces the item.
     */
    public static Choice choose(List<Choice> candidates, String item) {
        Choice best = null;
        int bestScore = Integer.MIN_VALUE;
        for (Choice candidate : candidates) {
            if (item != null && !item.equals(candidate.outputItem())) {
                continue;
            }
            int score = (candidate.unlocked() ? 4 : 0)
                    + (candidate.craftable() ? 2 : 0)
                    + (candidate.inventoryStation() ? 1 : 0);
            if (best == null || score > bestScore
                    || (score == bestScore && candidate.displayId() < best.displayId())) {
                best = candidate;
                bestScore = score;
            }
        }
        return best;
    }

    /** Batches needed to reach {@code requested} output items (always at least 1). */
    public static int batches(int requested, int outputPerBatch) {
        if (outputPerBatch <= 0) {
            return 0;
        }
        return Math.max(1, (requested + outputPerBatch - 1) / outputPerBatch);
    }

    /** True when a shaped/shapeless recipe no longer fits the 2×2 inventory grid. */
    public static boolean usesTable(int width, int height, int ingredientSlots) {
        return width > 2 || height > 2 || ingredientSlots > 4;
    }

    /** Output items produced by {@code batches} of the recipe. */
    public static int produced(int batches, int outputPerBatch) {
        return Math.max(0, batches) * Math.max(0, outputPerBatch);
    }
}
