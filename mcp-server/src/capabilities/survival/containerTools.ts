import { z } from "zod";
import type { ModClient } from "../../core/modClient.js";
import { defineTool, type ToolDefinition } from "../../shared/toolkit.js";
import { ensureUsable, errorResult, textResult } from "../../shared/toolResults.js";
import type { ContainerResult, TransferResult } from "../../core/protocol.js";
import { timeoutForTicks } from "./survivalShared.js";

const face = z.enum(["north", "east", "south", "west", "up", "down"]);

/**
 * Block-container tools: open/read/close chests, barrels, shulker boxes and
 * furnaces (with burn/cook progress), then move items between the container
 * and the player inventory with precise slot clicks.
 */
export function containerToolDefinitions(mod: ModClient): ToolDefinition[] {
  return [
    defineTool({
      name: "manage_container",
      title: "Manage container",
      summary: "Open, read or close a chest/furnace/barrel and report its slots.",
      description:
        "Open, read, or close a block container (chest, barrel, shulker, furnace, etc.) and report its slots and progress.",
      inputSchema: {
        action: z.enum(["open", "read", "close"]).describe("Container action"),
        pos: z.array(z.number()).length(3).optional().describe("open: container [x,y,z]"),
        face: face.optional().describe("open: clicked face"),
        timeoutTicks: z.number().int().min(10).max(400).optional().describe("open: timeout in ticks (default 100)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          if (args.action === "open" && args.pos === undefined) {
            return errorResult("'pos' is required for manage_container action 'open'");
          }
          const op = args.action === "open" ? "containerOpen" : args.action === "read" ? "containerRead" : "containerClose";
          const payload: Record<string, unknown> = { op };
          if (args.action === "open") {
            payload.pos = args.pos;
            if (args.face !== undefined) {
              payload.face = args.face;
            }
            if (args.timeoutTicks !== undefined) {
              payload.timeoutTicks = args.timeoutTicks;
            }
          }
          const timeout = args.action === "open" ? timeoutForTicks(args.timeoutTicks, 100) : 15000;
          const result = await mod.survival<ContainerResult>(payload, timeout);
          return textResult(result);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "transfer_items",
      title: "Transfer items",
      summary: "Move items between the open container and the player inventory.",
      description:
        "Move items between the open container and player inventory by direction (deposit/withdraw) or explicit raw slots.",
      inputSchema: {
        direction: z
          .enum(["deposit", "withdraw"])
          .optional()
          .describe("deposit (default) or withdraw; mutually exclusive with fromSlots"),
        fromSlots: z.array(z.number().int().min(0)).optional().describe("Source raw slots"),
        toSlots: z.array(z.number().int().min(0)).optional().describe("Target raw slots"),
        item: z.string().optional().describe("Exact item id filter"),
        count: z.number().int().min(1).max(2304).optional().describe("Max items to move"),
        dryRun: z.boolean().optional().describe("Preview plan without clicking"),
        timeoutTicks: z.number().int().min(20).max(600).optional().describe("Timeout in ticks (default 200)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          if (args.direction !== undefined && args.fromSlots !== undefined) {
            return errorResult("pass either 'direction' or 'fromSlots', not both");
          }
          const payload: Record<string, unknown> = { op: "containerTransfer" };
          for (const key of ["direction", "fromSlots", "toSlots", "item", "count", "dryRun", "timeoutTicks"] as const) {
            if (args[key] !== undefined) {
              payload[key] = args[key];
            }
          }
          const result = await mod.survival<TransferResult>(payload, timeoutForTicks(args.timeoutTicks, 200));
          return textResult(result);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),
  ];
}
