import { z } from "zod";
import type { ModClient } from "../../core/modClient.js";
import { defineTool, type ToolDefinition } from "../../shared/toolkit.js";
import { ensureUsable, errorResult, textResult } from "../../shared/toolResults.js";
import type { EquipmentResult, EquipmentStateResult } from "../../core/protocol.js";
import { timeoutForTicks } from "./survivalShared.js";

/**
 * Equipment management: armor/offhand equip and unequip, plus automatic best
 * armor, best tool for a block and best weapon selection.
 */
export function equipmentToolDefinitions(mod: ModClient): ToolDefinition[] {
  return [
    defineTool({
      name: "manage_equipment",
      title: "Manage equipment",
      summary: "Read armor, equip/unequip gear and auto-pick the best armor/tool/weapon.",
      description:
        "Read equipped gear (state), equip/unequip a slot, or auto-equip the best armor, tool (for targetBlock/targetPos), or weapon (best).",
      inputSchema: {
        action: z.enum(["state", "equip", "unequip", "best"]).describe("Action"),
        item: z.string().optional().describe("equip: item id"),
        slot: z.enum(["head", "chest", "legs", "feet", "offhand", "main"]).optional().describe("Target slot"),
        mode: z.enum(["armor", "tool", "weapon"]).optional().describe("best: category to optimize"),
        targetBlock: z.string().optional().describe("best tool: block id"),
        targetPos: z.array(z.number()).length(3).optional().describe("best tool: block [x,y,z]"),
        targetEntity: z.string().optional().describe("Reserved"),
        dryRun: z.boolean().optional().describe("Preview without equipping"),
        timeoutTicks: z.number().int().min(20).max(300).optional().describe("Timeout in ticks (default 200)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          if (args.action === "state") {
            const state = await mod.survival<EquipmentStateResult>({ op: "equipmentState" }, 15000);
            return textResult(state);
          }
          if (args.action === "best" && args.mode === undefined) {
            return errorResult("'mode' is required for manage_equipment action 'best'");
          }
          if (args.action === "best" && args.mode === "tool"
            && args.targetBlock === undefined && args.targetPos === undefined) {
            return errorResult("best tool needs 'targetBlock' or 'targetPos'");
          }
          const payload: Record<string, unknown> = { op: "equipmentAction", action: args.action };
          for (const key of ["item", "slot", "mode", "targetBlock", "targetPos", "targetEntity", "dryRun", "timeoutTicks"] as const) {
            if (args[key] !== undefined) {
              payload[key] = args[key];
            }
          }
          const result = await mod.survival<EquipmentResult>(payload, timeoutForTicks(args.timeoutTicks, 200));
          return textResult(result);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),
  ];
}
