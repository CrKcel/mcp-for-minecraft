package crkcel.mcpForMinecraft.client.survival.trade;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Pure villager-trade math: stock limits, per-trade payment requirements and
 * missing-payment detection. Prices themselves come from the live offer and are
 * re-checked before every trade.
 */
public final class TradeMath {
    public record Cost(String item, int count) {
    }

    private TradeMath() {
    }

    /** How many trades are possible with the remaining stock and the requested count. */
    public static int availableTrades(int uses, int maxUses, int requested) {
        int stock = Math.max(0, maxUses - uses);
        return Math.max(0, Math.min(stock, Math.max(0, requested)));
    }

    /** Total items required for {@code trades} repetitions of the given per-trade costs. */
    public static List<Cost> required(List<Cost> perTrade, int trades) {
        Map<String, Integer> totals = new LinkedHashMap<>();
        for (Cost cost : perTrade) {
            totals.merge(cost.item(), cost.count() * Math.max(0, trades), Integer::sum);
        }
        List<Cost> result = new ArrayList<>();
        totals.forEach((item, count) -> result.add(new Cost(item, count)));
        return result;
    }

    /** Items the player is short of for the requested number of trades. */
    public static List<Cost> missing(List<Cost> perTrade, int trades, Map<String, Integer> inventory) {
        List<Cost> missing = new ArrayList<>();
        for (Cost cost : required(perTrade, trades)) {
            int available = inventory.getOrDefault(cost.item(), 0);
            if (available < cost.count()) {
                missing.add(new Cost(cost.item(), cost.count() - available));
            }
        }
        return missing;
    }

    public static boolean affordable(List<Cost> perTrade, int trades, Map<String, Integer> inventory) {
        return missing(perTrade, trades, inventory).isEmpty();
    }
}
