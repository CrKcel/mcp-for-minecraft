import { z } from "zod";
import { labDistance, parseHex } from "../build/color.js";
import type { ModClient } from "../../core/modClient.js";
import { defineTool, type ToolDefinition } from "../../shared/toolkit.js";
import { ensureUsable, errorResult, textResult } from "../../shared/toolResults.js";
import { parseStateSpec } from "../build/blockSpec.js";
import { categorySummary, filterPalette } from "../build/helpers.js";
import type { PaletteEntry } from "../../core/domain.js";

const MAX_SUGGESTIONS = 8;

function normalizeId(value: string): string {
  return value.includes(":") ? value : `minecraft:${value}`;
}

/** Nearby palette ids for a mistyped block id (prefix/contains heuristics). */
function suggestBlocks(palette: PaletteEntry[], base: string): string[] {
  const path = base.includes(":") ? base.split(":")[1] : base;
  const tokens = path.split("_").filter((token) => token.length > 2);
  const scored = palette
    .map((entry) => {
      let score = 0;
      if (entry.id.startsWith(base)) score += 4;
      if (entry.id.includes(path)) score += 3;
      for (const token of tokens) {
        if (entry.id.includes(token)) score += 1;
      }
      return { id: entry.id, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, MAX_SUGGESTIONS)
    .map((entry) => entry.id);
  return scored;
}

interface ValidatedBlock {
  input: string;
  valid: boolean;
  id: string;
  category?: string;
  tags?: string[];
  reason?: string;
  unknownProperties?: string[];
  invalidProperties?: Array<{ name: string; value: string; allowed?: string[] }>;
  suggestions?: string[];
}

function validateBlock(spec: string, palette: PaletteEntry[]): ValidatedBlock {
  const input = spec.trim();
  const parsed = parseStateSpec(input);
  if (!parsed || !parsed.base) {
    return { input, valid: false, id: input, reason: "malformed block state (expected ns:path[prop=value,...])" };
  }
  const id = normalizeId(parsed.base);
  const entry = palette.find((candidate) => candidate.id === id);
  if (!entry) {
    const suggestions = suggestBlocks(palette, id);
    return {
      input,
      valid: false,
      id,
      reason: "unknown block id (not present in the palette)",
      ...(suggestions.length > 0 ? { suggestions } : {}),
    };
  }
  const unknownProperties: string[] = [];
  const invalidProperties: Array<{ name: string; value: string; allowed?: string[] }> = [];
  for (const [name, value] of Object.entries(parsed.props)) {
    const allowed = entry.props?.[name];
    if (!allowed) {
      unknownProperties.push(name);
    } else if (!allowed.includes(value)) {
      invalidProperties.push({ name, value, allowed });
    }
  }
  const valid = unknownProperties.length === 0 && invalidProperties.length === 0;
  return {
    input,
    valid,
    id,
    category: entry.category,
    tags: entry.tags,
    ...(valid
      ? {}
      : {
          reason: "invalid block state properties",
          ...(unknownProperties.length > 0 ? { unknownProperties } : {}),
          ...(invalidProperties.length > 0 ? { invalidProperties } : {}),
        }),
    ...(valid ? {} : { suggestions: suggestBlocks(palette, id) }),
  };
}

export function paletteToolDefinitions(mod: ModClient): ToolDefinition[] {
  return [
  defineTool({
    name: "get_palette",
    title: "Get block palette",
    summary: "Block palette with colours; filter by category/tag/id prefix/regex or nearest hex colour.",
    description:
      "Returns blocks with their average texture colour, category and tags, extracted at runtime from vanilla + installed mods + resource packs. " +
      "Use category/tag/id/idPrefix/idContains/idRegex filters to keep the list small (idPrefix \"minecraft:waxed_oxidized\" " +
      "enumerates a whole block family). Pass hex to instead get the blocks whose average colour is closest to that colour " +
      "(CIELAB distance, sorted, with a distance field) — the palette is also available inside build scripts as palette.nearest/palette.find.",
    inputSchema: {
      hex: z
        .string()
        .optional()
        .describe("Target colour, e.g. #ff8800 — switches the tool to nearest-colour search"),
      k: z.number().int().min(1).max(50).optional().describe("Number of nearest-colour results (default 8, hex only)"),
      category: z.string().optional().describe("e.g. wool, concrete, planks, terracotta, stone, other"),
      tag: z.string().optional().describe("Block tag, e.g. minecraft:wool"),
      id: z.string().optional().describe("Exact block id, e.g. minecraft:oxidized_cut_copper"),
      idPrefix: z.string().optional().describe("Block id prefix, e.g. minecraft:waxed_oxidized"),
      idContains: z.string().optional().describe("Block id substring, e.g. copper"),
      idRegex: z.string().optional().describe("JavaScript regular expression matched against the full block id"),
      limit: z.number().int().min(1).max(1000).optional().describe("Max entries (default 100, listing mode only)"),
    },
    async handler(args) {
      try {
        const notReady = await ensureUsable(mod);
        if (notReady) {
          return errorResult(notReady);
        }
        const palette = await mod.getPalette();
        const filtered = filterPalette(palette, {
          category: args.category,
          tag: args.tag,
          id: args.id,
          idPrefix: args.idPrefix,
          idContains: args.idContains,
          idRegex: args.idRegex,
        });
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

  defineTool({
    name: "validate_blocks",
    title: "Validate block ids",
    summary: "Batch-check block ids and state properties against the live palette, with suggestions.",
    description:
      "Checks one or more block specs (id or id[prop=value,...]) against the palette built from the running game. " +
      "Use it before a large build to catch typos and invalid properties in one call instead of trial-and-error " +
      "through dryRun. Invalid ids return prefix/token-based suggestions; invalid properties list the allowed values.",
    inputSchema: {
      blocks: z.array(z.string()).min(1).max(500).describe("Block specs to check, e.g. [\"minecraft:stone\", \"oak_stairs[facing=north]\"]"),
    },
    async handler(args) {
      try {
        const notReady = await ensureUsable(mod);
        if (notReady) {
          return errorResult(notReady);
        }
        const palette = await mod.getPalette();
        const results = args.blocks.map((spec) => validateBlock(spec, palette.blocks));
        const invalid = results.filter((entry) => !entry.valid);
        return textResult({
          total: results.length,
          valid: results.length - invalid.length,
          invalid: invalid.length,
          blocks: results,
        });
      } catch (error) {
        return errorResult((error as Error).message);
      }
    },
  }),
  ];
}
