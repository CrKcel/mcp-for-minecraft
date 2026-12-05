import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { ModClient } from "../../core/modClient.js";
import { defineTool, type ToolDefinition } from "../../shared/toolkit.js";
import { ensureUsable, errorResult, textResult } from "../../shared/toolResults.js";
import type {
  PlayerState,
  SurvivalActionResult,
  SurvivalEntity,
  SurvivalInventory,
  SurvivalState,
} from "../../core/protocol.js";
import { containerToolDefinitions } from "./containerTools.js";
import { craftToolDefinitions } from "./craftTools.js";
import { equipmentToolDefinitions } from "./equipmentTools.js";
import { entityRef, slotRef, TICK_MS } from "./survivalShared.js";
import { tradeToolDefinitions } from "./tradeTools.js";
import { workstationToolDefinitions } from "./workstationTools.js";

/**
 * Survival-mode tools. They drive the actual player client — synthetic key input,
 * vanilla container clicks, real attack/dig timing — so everything obeys survival
 * rules: no free blocks, fall damage, hunger and hostile mobs are all real. One
 * sustained action runs at a time; submitting a new one cancels the previous,
 * and stop_actions cancels immediately.
 *
 * Disclosure: the toolkit is aimed at survival-family game modes (survival,
 * adventure); get_status hides it while the player is in creative or spectator,
 * where the building toolkit is the right one. stop_actions stays registered in
 * every mode so a running action can always be cancelled after a mid-action
 * /gamemode switch.
 */

/**
 * Whether the survival toolkit fits the player's current game mode. Uses the
 * explicit gameMode string when the mod reports it (survival/creative/adventure/
 * spectator); falls back to the creative/spectator flags of older mods, where
 * survival and adventure are indistinguishable and both keep the toolkit.
 */
export function survivalToolkitActive(
  player: Pick<PlayerState, "gameMode" | "creative" | "spectator">,
): boolean {
  if (player.gameMode) {
    return player.gameMode !== "creative" && player.gameMode !== "spectator";
  }
  return !player.creative && !player.spectator;
}

export function survivalToolDefinitions(mod: ModClient): ToolDefinition[] {
  const core: ToolDefinition[] = [
    defineTool({
      name: "get_survival_state",
      title: "Get survival state",
      summary: "Health, hunger, air, XP, effects, armor, held item and the current action.",
      description:
        "Return player survival vitals (health, hunger, air, XP, effects, armor, held item), active action, and open menu.",
      inputSchema: {},
      async handler() {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const state = await mod.survival<SurvivalState>({ op: "state" }, 15000);
          return textResult(state);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "scan_entities",
      title: "Scan nearby entities",
      summary: "Nearby living entities with health, distance and hostility.",
      description:
        "Scan nearby living entities (mobs, animals, players) sorted nearest first, with uuid, position, health, and hostility.",
      inputSchema: {
        radius: z.number().int().min(4).max(96).optional().describe("Search radius (default 32)"),
        type: z.string().optional().describe('Type or name substring, e.g. "zombie"'),
        limit: z.number().int().min(1).max(100).optional().describe("Max results (default 30)"),
        includePlayers: z.boolean().optional().describe("Include players (default true)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const result = await mod.survival<{ count: number; entities: SurvivalEntity[] }>(
            { op: "scan", ...args },
            20000,
          );
          return textResult(result);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "manage_inventory",
      title: "Manage inventory",
      summary: "Read the inventory and run select/swap/move/drop actions on slots.",
      description:
        "List player inventory (omit action) or perform select, swap, move, drop, or dropAll on slots.",
      inputSchema: {
        action: z.enum(["select", "swap", "move", "drop", "dropAll"]).optional().describe("Omit to list inventory"),
        slot: slotRef.optional().describe("select: hotbar 0-8; swap/move/drop: source slot"),
        to: z.number().int().min(0).max(8).optional().describe("swap: target hotbar 0-8"),
        count: z.number().int().min(1).max(64).optional().describe("drop: 1 for single item, omit for full stack"),
        item: z.string().optional().describe("dropAll: item id to drop"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          if (!args.action) {
            const result = await mod.survival<{ inventory: SurvivalInventory }>({ op: "inventory" }, 20000);
            return textResult(result.inventory);
          }
          if (args.action !== "select" && args.action !== "dropAll" && args.slot === undefined) {
            return errorResult("'slot' is required for swap/move/drop");
          }
          const payload: Record<string, unknown> = { op: "inventoryAction", action: args.action };
          if (args.slot !== undefined) {
            payload.slot = args.slot;
          }
          if (args.to !== undefined) {
            payload.to = args.to;
          }
          if (args.count !== undefined) {
            payload.count = args.count;
          }
          if (args.item !== undefined) {
            payload.item = args.item;
          }
          const result = await mod.survival<SurvivalActionResult>(payload, 20000);
          return textResult(result);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "look_at",
      title: "Look at position",
      summary: "Aim the view at a position, entity or absolute yaw/pitch.",
      description:
        "Aim the player's view at a position [x,y,z], an entity (uuid or type), or absolute yaw/pitch.",
      inputSchema: {
        pos: z.array(z.number()).length(3).optional().describe("Target [x,y,z]"),
        entity: z.string().optional().describe("Entity uuid"),
        type: z.string().optional().describe("Entity type/name substring (nearest)"),
        yaw: z.number().optional().describe("Yaw in degrees (0=+Z, 90=-X)"),
        pitch: z.number().min(-90).max(90).optional().describe("Pitch in degrees (-90=up)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const result = await mod.survival<SurvivalActionResult>({ op: "look", ...args }, 15000);
          return textResult(result);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "walk_to",
      title: "Walk to position",
      summary: "Walk the player to coordinates (native steering or Baritone).",
      description:
        "Walk the player to [x,y,z] (native steering or Baritone pathing if installed). Blocks until arrived, stuck, or timeout.",
      inputSchema: {
        target: z.array(z.number()).length(3).describe("Destination [x,y,z]"),
        engine: z.enum(["auto", "native", "baritone"]).optional().describe("Pathing engine (default auto)"),
        sprint: z.boolean().optional().describe("Sprint (default false)"),
        sneak: z.boolean().optional().describe("Sneak (default false)"),
        jump: z.boolean().optional().describe("Auto-jump 1-block steps (default true)"),
        arriveRadius: z.number().min(0.5).max(8).optional().describe("Arrival radius (default 1.2)"),
        timeoutTicks: z.number().int().min(1).max(2400).optional().describe("Timeout in ticks (default 600)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const timeoutMs = (args.timeoutTicks ?? 600) * TICK_MS + 10000;
          const result = await mod.survival<SurvivalActionResult>(
            { op: "walk", ...args },
            timeoutMs,
          );
          return textResult(result);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "follow_entity",
      title: "Follow entity",
      summary: "Follow an entity for a duration, keeping close distance.",
      description:
        "Follow an entity (by uuid or type) for durationTicks, staying within arriveRadius.",
      inputSchema: {
        entity: z.string().optional().describe("Entity uuid"),
        type: z.string().optional().describe("Entity type/name substring (nearest)"),
        durationTicks: z.number().int().min(1).max(2400).optional().describe("Duration in ticks (default 200)"),
        arriveRadius: z.number().min(1).max(16).optional().describe("Follow distance (default 2.5)"),
        sprint: z.boolean().optional().describe("Sprint when behind (default true)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const timeoutMs = (args.durationTicks ?? 200) * TICK_MS + 10000;
          const result = await mod.survival<SurvivalActionResult>({ op: "follow", ...args }, timeoutMs);
          return textResult(result);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "attack_entity",
      title: "Attack entity",
      summary: "Melee-attack a target: approach, charged swings, optional crits.",
      description:
        "Melee-attack a living entity (by uuid or type) with charged swings, optional approach and jump crits.",
      inputSchema: {
        entity: z.string().optional().describe("Entity uuid"),
        type: z.string().optional().describe("Entity type/name substring (nearest)"),
        swings: z.number().int().min(1).max(64).optional().describe("Max swings (default 8)"),
        approach: z.boolean().optional().describe("Walk into reach (default true)"),
        crit: z.boolean().optional().describe("Jump-crit attacks (default true)"),
        sprint: z.boolean().optional().describe("Sprint while approaching (default false)"),
        timeoutTicks: z.number().int().min(1).max(600).optional().describe("Timeout in ticks (default 200)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const timeoutMs = (args.timeoutTicks ?? 200) * TICK_MS + 10000;
          const result = await mod.survival<SurvivalActionResult>({ op: "attack", ...args }, timeoutMs);
          return textResult(result);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "use_item",
      title: "Use held item",
      summary: "Hold right-click on the held item: eat, drink, shield, bow.",
      description:
        "Hold right-click on the main or offhand item (eat, drink, shield, bow, bucket); stops early when finished.",
      inputSchema: {
        ticks: z.number().int().min(1).max(600).optional().describe("Hold duration in ticks (default 60)"),
        hand: z.enum(["main", "offhand"]).optional().describe("Hand (default main)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const timeoutMs = (args.ticks ?? 60) * TICK_MS + 10000;
          const result = await mod.survival<SurvivalActionResult>(
            { op: "useItem", ticks: args.ticks, hand: args.hand },
            timeoutMs,
          );
          return textResult(result);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "interact_block",
      title: "Interact with block",
      summary: "Right-click a block: doors, chests, levers, beds, villagers' job sites.",
      description:
        "Right-click a block (doors, levers, buttons, beds, chests, till soil). Pass sneak:true to shift-click.",
      inputSchema: {
        pos: z.array(z.number()).length(3).describe("Block [x,y,z]"),
        face: z.enum(["north", "east", "south", "west", "up", "down"]).optional().describe("Face to click"),
        sneak: z.boolean().optional().describe("Hold sneak (default false)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const result = await mod.survival<SurvivalActionResult>({ op: "interactBlock", ...args }, 15000);
          return textResult(result);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "place_block",
      title: "Place block",
      summary: "Place the held block against a support face (bridging, towers, doors).",
      description:
        "Place the held block at an empty [x,y,z] attached to a neighbouring solid block (consumes the item).",
      inputSchema: {
        pos: z.array(z.number()).length(3).describe("Target empty [x,y,z]"),
        face: z
          .enum(["north", "east", "south", "west", "up", "down"])
          .optional()
          .describe("Support face (default: auto)"),
        fromSlot: z.number().int().min(0).max(8).optional().describe("Hotbar slot to select first"),
        sneak: z.boolean().optional().describe("Hold sneak (default false)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const result = await mod.survival<SurvivalActionResult>({ op: "place", ...args }, 15000);
          return textResult(result);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "dig_block",
      title: "Dig block",
      summary: "Survival-dig one block with hold-attack timing and tool rules.",
      description:
        "Mine one block at [x,y,z] with survival timing and tool rules. Set autoTool:true to auto-select the best tool.",
      inputSchema: {
        pos: z.array(z.number()).length(3).describe("Block [x,y,z]"),
        face: z.enum(["north", "east", "south", "west", "up", "down"]).optional().describe("Face to dig"),
        autoTool: z.boolean().optional().describe("Auto-select best tool (default false)"),
        timeoutTicks: z.number().int().min(1).max(1200).optional().describe("Timeout in ticks (default 400)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const timeoutMs = (args.timeoutTicks ?? 400) * TICK_MS + 10000;
          const result = await mod.survival<SurvivalActionResult>({ op: "dig", ...args }, timeoutMs);
          return textResult(result);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "stop_actions",
      title: "Stop survival actions",
      summary: "Cancel the running walk/attack/dig/use/follow and release all keys.",
      description:
        "Immediately cancel any active survival action, release held keys, stop pathing, and close tool-opened screens.",
      audience: "always",
      inputSchema: {},
      async handler() {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const result = await mod.survival<SurvivalActionResult>({ op: "stop" }, 15000);
          return textResult(result);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),
  ];

  // Domain tool modules are inserted before look_at so the public order matches
  // the docs: equipment → recipes → containers → workstations → trading.
  const equipment = equipmentToolDefinitions(mod);
  const craft = craftToolDefinitions(mod);
  const containers = containerToolDefinitions(mod);
  const workstations = workstationToolDefinitions(mod);
  const trade = tradeToolDefinitions(mod);
  const lookIndex = core.findIndex((tool) => tool.name === "look_at");
  const definitions = lookIndex < 0
    ? [...core, ...equipment, ...craft, ...containers, ...workstations, ...trade]
    : [
        ...core.slice(0, lookIndex),
        ...equipment,
        ...craft,
        ...containers,
        ...workstations,
        ...trade,
        ...core.slice(lookIndex),
      ];

  // Everything except stop_actions is only disclosed in survival-family modes;
  // stop_actions keeps audience "always" (see the module comment).
  return definitions.map((tool) => ({
    ...tool,
    audience: tool.audience ?? "survival",
  })) as ToolDefinition[];
}
