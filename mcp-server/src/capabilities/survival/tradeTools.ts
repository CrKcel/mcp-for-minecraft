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
        "List a villager/wandering trader's offers (action:'offers') or execute an offer by index (action:'trade').",
      inputSchema: {
        entity: z.string().optional().describe("Merchant uuid"),
        type: z.string().optional().describe("Entity type/name substring (nearest)"),
        action: z.enum(["offers", "trade"]).describe("List offers or trade"),
        index: z.number().int().min(0).max(63).optional().describe("trade: offer index"),
        count: z.number().int().min(1).max(64).optional().describe("trade: repeat count (default 1)"),
        dryRun: z.boolean().optional().describe("Check affordability without trading"),
        keepOpen: z.boolean().optional().describe("Keep screen open after trading"),
        timeoutTicks: z.number().int().min(20).max(600).optional().describe("Timeout in ticks (default 400)"),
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
