import { z } from "zod";
import type { ModClient } from "../../core/modClient.js";
import { defineTool, type ToolDefinition } from "../../shared/toolkit.js";
import { ensureUsable, errorResult, textResult } from "../../shared/toolResults.js";
import type { WorkstationResult } from "../../core/protocol.js";
import { timeoutForTicks } from "./survivalShared.js";

const pos = z.array(z.number()).length(3).describe("Block [x,y,z]");
const itemOrSlot = z
  .union([z.string(), z.number().int().min(0).max(1)])
  .describe("Item id or slot 0/1");

/**
 * Workstation tools (anvil, enchanting table, grindstone). Each tool reuses an
 * already-open matching menu or opens one at pos, moves the requested items
 * into the input slots, applies the action and takes the result.
 */
export function workstationToolDefinitions(mod: ModClient): ToolDefinition[] {
  return [
    defineTool({
      name: "use_anvil",
      title: "Use anvil",
      summary: "Combine, repair or rename items at an anvil and take the result.",
      description:
        "Combine, repair, or rename items at an anvil, reporting XP cost and taking the result when take is true.",
      inputSchema: {
        pos: pos.optional().describe("Anvil [x,y,z] (omit if already open)"),
        base: itemOrSlot.optional().describe("Base item id or slot 0"),
        addition: itemOrSlot.optional().describe("Addition item id or slot 1"),
        name: z.string().max(50).optional().describe("New name (empty clears)"),
        take: z.boolean().optional().describe("Take result (default true)"),
        keepOpen: z.boolean().optional().describe("Keep screen open"),
        timeoutTicks: z.number().int().min(20).max(600).optional().describe("Timeout in ticks (default 200)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const payload: Record<string, unknown> = { op: "workstation", station: "anvil", action: "use" };
          for (const key of ["pos", "base", "addition", "name", "take", "keepOpen", "timeoutTicks"] as const) {
            if (args[key] !== undefined) {
              payload[key] = args[key];
            }
          }
          const result = await mod.survival<WorkstationResult>(payload, timeoutForTicks(args.timeoutTicks, 200));
          return textResult(result);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "enchant_item",
      title: "Enchant item",
      summary: "Read enchanting-table offers and apply one enchantment.",
      description:
        "List enchanting-table offers (omit option) or apply option 1-3 using lapis lazuli.",
      inputSchema: {
        pos: pos.optional().describe("Enchanting table [x,y,z] (omit if open)"),
        item: z.string().optional().describe("Item id (omit to use slot 0)"),
        lapis: z.number().int().min(1).max(3).optional().describe("Lapis count (default 3)"),
        option: z.number().int().min(1).max(3).optional().describe("Offer 1-3 to apply"),
        take: z.boolean().optional().describe("Take result (default true)"),
        keepOpen: z.boolean().optional().describe("Keep screen open"),
        timeoutTicks: z.number().int().min(20).max(600).optional().describe("Timeout in ticks (default 200)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const payload: Record<string, unknown> = {
            op: "workstation",
            station: "enchanting_table",
            action: "use",
          };
          for (const key of ["pos", "item", "lapis", "option", "take", "keepOpen", "timeoutTicks"] as const) {
            if (args[key] !== undefined) {
              payload[key] = args[key];
            }
          }
          const result = await mod.survival<WorkstationResult>(payload, timeoutForTicks(args.timeoutTicks, 200));
          return textResult(result);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "use_grindstone",
      title: "Use grindstone",
      summary: "Remove enchantments or repair items at a grindstone.",
      description:
        "Remove enchantments or repair one or two items at a grindstone and take the result when take is true.",
      inputSchema: {
        pos: pos.optional().describe("Grindstone [x,y,z] (omit if open)"),
        items: z.array(itemOrSlot).min(1).max(2).optional().describe("1-2 item ids or slots 0/1"),
        take: z.boolean().optional().describe("Take result (default true)"),
        keepOpen: z.boolean().optional().describe("Keep screen open"),
        timeoutTicks: z.number().int().min(20).max(600).optional().describe("Timeout in ticks (default 200)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const payload: Record<string, unknown> = {
            op: "workstation",
            station: "grindstone",
            action: "use",
          };
          for (const key of ["pos", "items", "take", "keepOpen", "timeoutTicks"] as const) {
            if (args[key] !== undefined) {
              payload[key] = args[key];
            }
          }
          const result = await mod.survival<WorkstationResult>(payload, timeoutForTicks(args.timeoutTicks, 200));
          return textResult(result);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),
  ];
}
