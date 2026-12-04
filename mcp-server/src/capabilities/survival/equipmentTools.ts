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
        "state lists armor (head/chest/legs/feet), offhand, held item, selected hotbar slot and armor points. " +
        "equip moves an item id — or the best candidate for a slot — into the head/chest/legs/feet/offhand/main " +
        "slot (armor swaps are lossless). unequip moves a worn item to the first empty inventory slot. best with " +
        "mode 'armor' wears the strongest set, 'tool' picks the fastest correct tool for targetPos/targetBlock " +
        "and moves it to the held hotbar slot, 'weapon' picks the strongest weapon. dryRun reports candidates " +
        "and changes without clicking.",
      inputSchema: {
        action: z.enum(["state", "equip", "unequip", "best"]).describe("equipment action"),
        item: z.string().optional().describe("equip: item id to equip"),
        slot: z
          .enum(["head", "chest", "legs", "feet", "offhand", "main"])
          .optional()
          .describe("equip/unequip target slot"),
        mode: z.enum(["armor", "tool", "weapon"]).optional().describe("best: what to optimize"),
        targetBlock: z.string().optional().describe("best tool: block id to score tools against"),
        targetPos: z.array(z.number()).length(3).optional().describe("best tool: [x, y, z] block to score"),
        targetEntity: z.string().optional().describe("reserved: weapon scoring ignores entity type"),
        dryRun: z.boolean().optional().describe("report candidates/changes without clicking"),
        timeoutTicks: z.number().int().min(20).max(300).optional().describe("tick budget (default 200 = 10s)"),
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
