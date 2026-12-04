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
        "Opens a block container (chest, barrel, shulker box, furnace family, hopper, dispenser, …) and reports " +
        "kind, title, containerId, slot count, empty container slots, slot roles (ingredient/fuel/result, " +
        "input/additional, payment/result) and every non-empty item by raw slot. Furnaces also report lit/burn/" +
        "cook progress. action 'read' re-reads the currently open menu without clicking; 'close' closes it. The " +
        "menu stays open after 'open' so transfer_items (or a workstation tool) can use it; stop_actions closes " +
        "screens this toolkit opened.",
      inputSchema: {
        action: z.enum(["open", "read", "close"]).describe("container action"),
        pos: z.array(z.number()).length(3).optional().describe("open: [x, y, z] container block position"),
        face: face.optional().describe("open: clicked face (default faces the player)"),
        timeoutTicks: z.number().int().min(10).max(400).optional().describe("open: tick budget (default 100 = 5s)"),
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
        "Moves item stacks between the currently open container and the player's main inventory + hotbar. " +
        "direction 'deposit' goes player → container, 'withdraw' container → player (default deposit); or pass " +
        "explicit fromSlots (and optional toSlots) raw menu slot indices. item filters by exact item id, count " +
        "caps the total moved, dryRun returns the click plan only. Result slots are skipped in automatic mode; " +
        "partial moves report no_space/partial and always leave the cursor empty when possible. Open the " +
        "container with manage_container first.",
      inputSchema: {
        direction: z
          .enum(["deposit", "withdraw"])
          .optional()
          .describe("deposit player→container (default) or withdraw container→player; not with fromSlots"),
        fromSlots: z.array(z.number().int().min(0)).optional().describe("explicit source raw slots"),
        toSlots: z.array(z.number().int().min(0)).optional().describe("explicit target raw slots"),
        item: z.string().optional().describe("exact item id (may omit minecraft:); omit for any item"),
        count: z.number().int().min(1).max(2304).optional().describe("max items to move; omit for all matches"),
        dryRun: z.boolean().optional().describe("return the plan without clicking"),
        timeoutTicks: z.number().int().min(20).max(600).optional().describe("tick budget (default 200 = 10s)"),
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
