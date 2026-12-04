import { z } from "zod";
import type { ModClient } from "../../core/modClient.js";
import { defineTool, type ToolDefinition } from "../../shared/toolkit.js";
import { ensureUsable, errorResult, textResult } from "../../shared/toolResults.js";
import type { TradeResult } from "../../core/protocol.js";
import { timeoutForTicks } from "./survivalShared.js";

/**
 * Villager / wandering-trader tools. Offers are read from the merchant menu so
 * every page is visible, and trades are executed one server-confirmed step at
 * a time.
 */
export function tradeToolDefinitions(mod: ModClient): ToolDefinition[] {
  return [
    defineTool({
      name: "trade_villager",
      title: "Trade with villager",
      summary: "List a villager's complete offers and execute a selected trade.",
      description:
        "Opens the merchant screen for a villager/wandering trader (entity uuid or nearest type/name match) and " +
        "either lists every offer — including scroll pages — or executes the offer at 'index' up to 'count' " +
        "times. Each offer reports costA/costB/result, uses, maxUses, xp, demand and out-of-stock. Payment and " +
        "stock are re-checked before every trade; shortages, sold-out offers and price changes return business " +
        "statuses without overspending. dryRun checks affordability; offers mode always keeps the screen open. " +
        "Villagers restock on their own — no auto-restocking here.",
      inputSchema: {
        entity: z.string().optional().describe("merchant uuid from scan_entities"),
        type: z.string().optional().describe("type/name filter; nearest merchant is used"),
        action: z.enum(["offers", "trade"]).describe("list offers or execute a trade"),
        index: z.number().int().min(0).max(63).optional().describe("offer index for action 'trade'"),
        count: z.number().int().min(1).max(64).optional().describe("number of trades (default 1)"),
        dryRun: z.boolean().optional().describe("check costs and stock without clicking"),
        keepOpen: z.boolean().optional().describe("keep the merchant screen open after trading"),
        timeoutTicks: z.number().int().min(20).max(600).optional().describe("tick budget (default 400 = 20s)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          if (args.entity === undefined && args.type === undefined) {
            return errorResult("provide 'entity' uuid or a 'type' filter");
          }
          if (args.action === "trade" && args.index === undefined) {
            return errorResult("'index' is required for trade_villager action 'trade'");
          }
          const payload: Record<string, unknown> = { op: "villager", action: args.action };
          for (const key of ["entity", "type", "index", "count", "dryRun", "keepOpen", "timeoutTicks"] as const) {
            if (args[key] !== undefined) {
              payload[key] = args[key];
            }
          }
          const result = await mod.survival<TradeResult>(payload, timeoutForTicks(args.timeoutTicks, 400));
          return textResult(result);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),
  ];
}
