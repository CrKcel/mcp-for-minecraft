import { z } from "zod";
import { labDistance, parseHex } from "../build/color.js";
import type { ModClient } from "../../core/modClient.js";
import { defineTool, type ToolDefinition } from "../../shared/toolkit.js";
import { ensureUsable, errorResult, textResult } from "../../shared/toolResults.js";
import { categorySummary, filterPalette } from "../build/helpers.js";

export function paletteToolDefinitions(mod: ModClient): ToolDefinition[] {
  return [
  defineTool({
    name: "get_palette",
    title: "Get block palette",
    summary: "Block palette with average colours; optional nearest-colour search via hex.",
    description:
      "Returns blocks with their average texture colour, category and tags, extracted at runtime from vanilla + installed mods + resource packs. " +
      "Use category/tag filters to keep the list small. Pass hex to instead get the blocks whose average colour is " +
      "closest to that colour (CIELAB distance, sorted, with a distance field) — the palette is also available inside " +
      "build scripts as palette.nearest/palette.find.",
    inputSchema: {
      hex: z
        .string()
        .optional()
        .describe("Target colour, e.g. #ff8800 — switches the tool to nearest-colour search"),
      k: z.number().int().min(1).max(50).optional().describe("Number of nearest-colour results (default 8, hex only)"),
      category: z.string().optional().describe("e.g. wool, concrete, planks, terracotta, stone, other"),
      tag: z.string().optional().describe("Block tag, e.g. minecraft:wool"),
      limit: z.number().int().min(1).max(1000).optional().describe("Max entries (default 100, listing mode only)"),
    },
    async handler(args) {
      try {
        const notReady = await ensureUsable(mod);
        if (notReady) {
          return errorResult(notReady);
        }
        const palette = await mod.getPalette();
        const filtered = filterPalette(palette, args.category, args.tag);
        if (args.hex) {
          const target = parseHex(args.hex);
          const scored = filtered
            .map((entry) => ({ ...entry, distance: labDistance(target, parseHex(entry.hex)) }))
            .sort((a, b) => a.distance - b.distance)
            .slice(0, args.k ?? 8)
            .map((entry) => ({
              id: entry.id,
              hex: entry.hex,
              category: entry.category,
              distance: Number(entry.distance.toFixed(2)),
            }));
          return textResult({ target: args.hex, matched: filtered.length, results: scored });
        }
        return textResult({
          totalBlocks: palette.blocks.length,
          totalRegistryBlocks: palette.allBlocks.length,
          matched: filtered.length,
          categories: categorySummary(palette),
          blocks: filtered.sort((a, b) => a.id.localeCompare(b.id)).slice(0, args.limit ?? 100),
        });
      } catch (error) {
        return errorResult((error as Error).message);
      }
    },
  }),
  ];
}
