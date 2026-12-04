import { z } from "zod";
import type { ModClient } from "../../core/modClient.js";
import { defineTool, type ToolDefinition } from "../../shared/toolkit.js";
import { ensureUsable, errorResult, textResult } from "../../shared/toolResults.js";
import type { WorkstationResult } from "../../core/protocol.js";
import { timeoutForTicks } from "./survivalShared.js";

const pos = z.array(z.number()).length(3).describe("[x, y, z] workstation block position");
const itemOrSlot = z
  .union([z.string(), z.number().int().min(0).max(1)])
  .describe("item id to move into the slot, or 0/1 to keep the slot's current item");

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
        "Merges/repairs two items or renames one at an anvil. Optionally passes the base/addition item ids " +
        "(whole stacks stay in the inventory; one item is moved) or 0/1 to keep the item already in that input " +
        "slot. name sets the result name (empty string clears it). Returns the XP level cost and the result item, " +
        "takes the result when take is true (insufficient levels are reported without taking), and closes the " +
        "anvil only when this toolkit opened it and the action succeeded.",
      inputSchema: {
        pos: pos.optional().describe("anvil position; omit when an anvil screen is already open"),
        base: itemOrSlot.optional().describe("base input item id or slot 0"),
        addition: itemOrSlot.optional().describe("addition input item id or slot 1"),
        name: z.string().max(50).optional().describe("result name; empty string clears it"),
        take: z.boolean().optional().describe("take the result (default true)"),
        keepOpen: z.boolean().optional().describe("keep the anvil screen open after success"),
        timeoutTicks: z.number().int().min(20).max(600).optional().describe("tick budget (default 200 = 10s)"),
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
        "Reads the three enchanting-table offers (level cost, lapis cost, clue and availability) and optionally " +
        "applies option 1-3. Moves the item into slot 0 and up to 'lapis' lapis lazuli into slot 1 first. Without " +
        "'option' it only lists offers and keeps the screen open; with 'option' it clicks the enchant button, " +
        "reports the resulting enchantments and takes the item when take is true. Level/lapis shortages are " +
        "returned as business statuses without consuming anything.",
      inputSchema: {
        pos: pos.optional().describe("enchanting table position; omit when the screen is already open"),
        item: z.string().optional().describe("item id to enchant; omit to use the item in slot 0"),
        lapis: z.number().int().min(1).max(3).optional().describe("lapis to place (default 3)"),
        option: z.number().int().min(1).max(3).optional().describe("enchantment option to apply"),
        take: z.boolean().optional().describe("take the enchanted item (default true)"),
        keepOpen: z.boolean().optional().describe("keep the enchanting screen open after success"),
        timeoutTicks: z.number().int().min(20).max(600).optional().describe("tick budget (default 200 = 10s)"),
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
        "Places one or two items into the grindstone inputs (item ids or 0/1 to keep the current slot content), " +
        "reads the combined/repair result and takes it when take is true. Returns no_result when the items " +
        "cannot be repaired or have no enchantments. The grindstone stays open on failure so items are not lost.",
      inputSchema: {
        pos: pos.optional().describe("grindstone position; omit when the screen is already open"),
        items: z
          .array(itemOrSlot)
          .min(1)
          .max(2)
          .optional()
          .describe("input item ids or slot indices 0/1"),
        take: z.boolean().optional().describe("take the result (default true)"),
        keepOpen: z.boolean().optional().describe("keep the grindstone open after success"),
        timeoutTicks: z.number().int().min(20).max(600).optional().describe("tick budget (default 200 = 10s)"),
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
