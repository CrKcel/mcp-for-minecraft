import { z } from "zod";
import type { ModClient } from "../../core/modClient.js";
import { defineTool, type ToolDefinition } from "../../shared/toolkit.js";
import { ensureUsable, errorResult, textResult } from "../../shared/toolResults.js";
import type { CraftResult, RecipeQueryResult } from "../../core/protocol.js";
import { timeoutForTicks } from "./survivalShared.js";

/**
 * Unified recipe & crafting tool: query recipes (server recipe manager in
 * singleplayer, unlocked client recipe book in multiplayer) or craft through
 * the vanilla recipe-placement packet.
 */
export function craftToolDefinitions(mod: ModClient): ToolDefinition[] {
  return [
    defineTool({
      name: "craft",
      title: "Query recipes or craft item",
      summary: "Search crafting/smelting/stonecutting/smithing recipes or craft an item.",
      description:
        "Search recipes and craftability (action:'query') or craft an item in the 2x2 grid or a nearby crafting table (action:'craft').",
      inputSchema: {
        action: z.enum(["query", "craft"]).describe("Search recipes or craft an item"),
        query: z.string().optional().describe("query: output name/id or recipe id substring"),
        output: z.string().optional().describe("query: exact output item id"),
        type: z
          .enum(["all", "crafting", "smelting", "blasting", "smoking", "campfire", "stonecutting", "smithing"])
          .optional()
          .describe("query: recipe type (default all)"),
        craftableOnly: z.boolean().optional().describe("query: only currently craftable recipes"),
        limit: z.number().int().min(1).max(50).optional().describe("query: max results (default 20)"),
        recipe: z.string().optional().describe("craft: recipe id (singleplayer)"),
        displayId: z.number().int().min(0).optional().describe("craft: displayId from query"),
        item: z.string().optional().describe("craft: output item id"),
        count: z.number().int().min(1).max(1024).optional().describe("craft: output count (default 1)"),
        station: z.enum(["auto", "inventory", "table"]).optional().describe("craft: station (default auto)"),
        tablePos: z.array(z.number()).length(3).optional().describe("craft: crafting table [x,y,z]"),
        dryRun: z.boolean().optional().describe("craft: preview without crafting"),
        keepOpen: z.boolean().optional().describe("craft: keep crafting table open"),
        timeoutTicks: z.number().int().min(20).max(1200).optional().describe("craft: timeout in ticks (default 400)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          if (args.action === "query") {
            const result = await mod.survival<RecipeQueryResult>(
              {
                op: "recipeQuery",
                ...(args.query !== undefined ? { query: args.query } : {}),
                ...(args.output !== undefined ? { output: args.output } : {}),
                ...(args.type !== undefined ? { type: args.type } : {}),
                ...(args.craftableOnly !== undefined ? { craftableOnly: args.craftableOnly } : {}),
                ...(args.limit !== undefined ? { limit: args.limit } : {}),
              },
              15000,
            );
            return textResult(result);
          }
          if (args.recipe === undefined && args.displayId === undefined && args.item === undefined) {
            return errorResult("provide one of 'recipe', 'displayId' or 'item'");
          }
          const payload: Record<string, unknown> = { op: "craft" };
          for (const key of [
            "recipe",
            "displayId",
            "item",
            "count",
            "station",
            "tablePos",
            "dryRun",
            "keepOpen",
            "timeoutTicks",
          ] as const) {
            if (args[key] !== undefined) {
              payload[key] = args[key];
            }
          }
          const result = await mod.survival<CraftResult>(payload, timeoutForTicks(args.timeoutTicks, 400));
          return textResult(result);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),
  ];
}
