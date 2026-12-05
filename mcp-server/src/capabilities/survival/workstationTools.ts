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
 * Unified workstation tool (anvil, enchanting table, grindstone). Reuses an
 * already-open matching menu or opens one at pos, moves the requested items
 * into the input slots, applies the action and takes the result.
 */
export function workstationToolDefinitions(mod: ModClient): ToolDefinition[] {
  return [
    defineTool({
      name: "use_workstation",
      title: "Use workstation",
      summary: "Use an anvil, enchanting table, or grindstone and take the result.",
      description:
        "Use a workstation (station:'anvil' to combine/repair/rename, 'enchanting_table' to list or apply offers 1-3, or 'grindstone' to disenchant/repair).",
      inputSchema: {
        station: z.enum(["anvil", "enchanting_table", "grindstone"]).describe("Workstation type"),
        pos: pos.optional().describe("Workstation [x,y,z] (omit if already open)"),
        base: itemOrSlot.optional().describe("anvil: base item id or slot 0"),
        addition: itemOrSlot.optional().describe("anvil: addition item id or slot 1"),
        name: z.string().max(50).optional().describe("anvil: new name (empty clears)"),
        item: z.string().optional().describe("enchanting_table: item id (omit to use slot 0)"),
        lapis: z.number().int().min(1).max(3).optional().describe("enchanting_table: lapis count (default 3)"),
        option: z.number().int().min(1).max(3).optional().describe("enchanting_table: offer 1-3 to apply (omit to list)"),
        items: z.array(itemOrSlot).min(1).max(2).optional().describe("grindstone: 1-2 item ids or slots 0/1"),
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
            station: args.station,
            action: "use",
          };
          const commonKeys = ["pos", "take", "keepOpen", "timeoutTicks"] as const;
          const stationKeys =
            args.station === "anvil"
              ? (["base", "addition", "name"] as const)
              : args.station === "enchanting_table"
                ? (["item", "lapis", "option"] as const)
                : (["items"] as const);
          for (const key of [...commonKeys, ...stationKeys]) {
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
