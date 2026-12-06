package crkcel.mcpForMinecraft.client.survival.trade;

import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class TradeMathTest {
    @Test
    void availableTradesIsLimitedByStock() {
        assertEquals(5, TradeMath.availableTrades(3, 12, 5));
        assertEquals(9, TradeMath.availableTrades(3, 12, 20));
        assertEquals(0, TradeMath.availableTrades(12, 12, 5));
        assertEquals(0, TradeMath.availableTrades(0, 0, 5));
    }

    @Test
    void requiredCostsScaleWithTradeCount() {
        List<TradeMath.Cost> costs = List.of(
                new TradeMath.Cost("minecraft:emerald", 2),
                new TradeMath.Cost("minecraft:wheat", 10));
        List<TradeMath.Cost> required = TradeMath.required(costs, 3);
        assertEquals(6, required.get(0).count());
        assertEquals(30, required.get(1).count());
    }

    @Test
    void missingPaymentReportsTheShortfall() {
        List<TradeMath.Cost> costs = List.of(new TradeMath.Cost("minecraft:emerald", 2));
        Map<String, Integer> inventory = Map.of("minecraft:emerald", 3);
        assertEquals(1, TradeMath.missing(costs, 2, inventory).getFirst().count());
        assertTrue(TradeMath.affordable(costs, 1, inventory));
        assertFalse(TradeMath.affordable(costs, 2, inventory));
    }
}
