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
        "Lists crafting/smelting/stonecutting/... recipes with ingredients, outputs, station and whether the " +
        "inventory can craft them right now. In singleplayer the full recipe manager is queried; on multiplayer " +
        "servers only recipes already unlocked in the recipe book are visible. Filter by product name/id " +
        "(query/output), recipe type and craftableOnly. Use displayId with craft_item later; recipe ids only " +
        "work in singleplayer.",
      inputSchema: {
        query: z.string().optional().describe("substring match on output item id/name or recipe id"),
        output: z.string().optional().describe("exact output item id (may omit minecraft:)"),
        type: z
          .enum(["all", "crafting", "smelting", "blasting", "smoking", "campfire", "stonecutting", "smithing"])
          .optional()
          .describe("recipe type filter (default all)"),
        craftableOnly: z.boolean().optional().describe("only recipes the inventory can craft now"),
        limit: z.number().int().min(1).max(50).optional().describe("max recipes returned (default 20)"),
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
        "Crafts a recipe through the vanilla recipe book: fills the 2×2 inventory grid or a nearby 3×3 crafting " +
        "table, quick-moves the result until the requested count is reached, returns leftover grid items and " +
        "closes the table it opened. Identify the recipe by displayId (from query_recipe, works in multiplayer), " +
        "recipe id (singleplayer only) or output item id. Missing ingredients are reported as " +
        "status 'missing_materials' without clicking anything. dryRun previews batches and materials. KeepOpen " +
        "leaves a tool-opened crafting table on screen.",
      inputSchema: {
        recipe: z.string().optional().describe("recipe id (singleplayer only)"),
        displayId: z.number().int().min(0).optional().describe("recipe display id from query_recipe"),
        item: z.string().optional().describe("output item id; the best available recipe is chosen"),
        count: z.number().int().min(1).max(1024).optional().describe("target output count (default 1)"),
        station: z
          .enum(["auto", "inventory", "table"])
          .optional()
          .describe("crafting station (default auto: 2×2 in inventory, 3×3 at a table)"),
        tablePos: z.array(z.number()).length(3).optional().describe("[x, y, z] crafting table position"),
        dryRun: z.boolean().optional().describe("preview only; no clicks"),
        keepOpen: z.boolean().optional().describe("keep a tool-opened crafting table open"),
        timeoutTicks: z.number().int().min(20).max(1200).optional().describe("tick budget (default 400 = 20s)"),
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
