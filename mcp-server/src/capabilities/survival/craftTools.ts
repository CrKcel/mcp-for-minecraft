import { z } from "zod";
import type { ModClient } from "../../core/modClient.js";
import { defineTool, type ToolDefinition } from "../../shared/toolkit.js";
import { ensureUsable, errorResult, textResult } from "../../shared/toolResults.js";
import type { CraftResult, RecipeQueryResult } from "../../core/protocol.js";
import { timeoutForTicks } from "./survivalShared.js";

/**
 * Recipe book tools: query recipes (server recipe manager in singleplayer, the
 * unlocked client recipe book in multiplayer) and craft through the vanilla
 * recipe-placement packet.
 */
export function craftToolDefinitions(mod: ModClient): ToolDefinition[] {
  return [
    defineTool({
      name: "query_recipe",
      title: "Query recipes",
      summary: "Find recipes, ingredients and what is currently craftable.",
      description:
        "Search crafting/smelting/stonecutting/smithing recipes, showing ingredients, outputs, displayId, and craftability.",
      inputSchema: {
        query: z.string().optional().describe("Output name/id or recipe id substring"),
        output: z.string().optional().describe("Exact output item id"),
        type: z
          .enum(["all", "crafting", "smelting", "blasting", "smoking", "campfire", "stonecutting", "smithing"])
          .optional()
          .describe("Recipe type (default all)"),
        craftableOnly: z.boolean().optional().describe("Only currently craftable recipes"),
        limit: z.number().int().min(1).max(50).optional().describe("Max results (default 20)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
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
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "craft_item",
      title: "Craft item",
      summary: "Craft a recipe in the 2×2 grid or at a nearby crafting table.",
      description:
        "Craft an item in the 2×2 inventory grid or a nearby crafting table by displayId, recipe id, or output item id.",
      inputSchema: {
        recipe: z.string().optional().describe("Recipe id (singleplayer)"),
        displayId: z.number().int().min(0).optional().describe("displayId from query_recipe"),
        item: z.string().optional().describe("Output item id"),
        count: z.number().int().min(1).max(1024).optional().describe("Output count (default 1)"),
        station: z.enum(["auto", "inventory", "table"]).optional().describe("Station (default auto)"),
        tablePos: z.array(z.number()).length(3).optional().describe("Crafting table [x,y,z]"),
        dryRun: z.boolean().optional().describe("Preview without crafting"),
        keepOpen: z.boolean().optional().describe("Keep crafting table open"),
        timeoutTicks: z.number().int().min(20).max(1200).optional().describe("Timeout in ticks (default 400)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          if (args.recipe === undefined && args.displayId === undefined && args.item === undefined) {
            return errorResult("provide one of 'recipe', 'displayId' or 'item'");
          }
          const payload: Record<string, unknown> = { op: "craft" };
          for (const key of ["recipe", "displayId", "item", "count", "station", "tablePos", "dryRun", "keepOpen", "timeoutTicks"] as const) {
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
