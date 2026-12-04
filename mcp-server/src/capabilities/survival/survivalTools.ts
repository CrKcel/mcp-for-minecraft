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
        "Reads the player's survival vitals: health/max health, hunger and saturation, air supply, XP level/progress, " +
        "game mode, armor points, active potion effects, held item, velocity, the currently running survival action " +
        "(if any), whether Baritone pathing is available and the open menu (kind/title/containerId/slots/" +
        "openedByTool) so a GUI can be reused or closed. Check this before/after combat, eating, or long walks.",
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
        "Radar for nearby living entities (mobs, animals, players): returns uuid, type, name, position, distance, " +
        "health/max health and a hostile flag, sorted nearest first. Use the uuid with attack_entity/follow_entity/" +
        "look_at. Hostile flag covers vanilla monsters; players are included unless includePlayers is false.",
      inputSchema: {
        radius: z.number().int().min(4).max(96).optional().describe("search radius in blocks (default 32, max 96)"),
        type: z
          .string()
          .optional()
          .describe('substring filter on entity type id or name, e.g. "zombie", "cow", "minecraft:skeleton"'),
        limit: z.number().int().min(1).max(100).optional().describe("max entities returned (default 30)"),
        includePlayers: z.boolean().optional().describe("include other players (default true)"),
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
        "Without 'action' the tool lists the inventory: 9 hotbar slots (index 0-8), 27 main slots, armor by " +
        "equipment slot name, offhand, per-item counts, and the open container's slot list if a chest/furnace screen " +
        "is open (including kind, slot roles and furnace burn/cook progress). With 'action': select a hotbar slot " +
        "as held, swap a slot with a hotbar slot, shift-move a slot between sections, drop one item or a whole " +
        "stack, or drop every stack of one item id. Slot references are raw numbers (active menu) or " +
        "{container, index} for the player inventory; while a container screen is open only raw indices address " +
        "the container. For richer container read/write use manage_container and transfer_items.",
      inputSchema: {
        action: z
          .enum(["select", "swap", "move", "drop", "dropAll"])
          .optional()
          .describe("omit to list the inventory"),
        slot: slotRef.optional().describe("select: hotbar index 0-8; swap/move/drop: source slot"),
        to: z.number().int().min(0).max(8).optional().describe("swap: destination hotbar index"),
        count: z
          .number().int().min(1).max(64).optional()
          .describe("drop: 1 to drop a single item, omit to drop the whole stack"),
        item: z.string().optional().describe("dropAll: item id (e.g. minecraft:cobblestone) whose stacks to drop"),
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
        "Turns the player's view instantly: at a block/eye position (pos), at an entity (entity uuid or type " +
        "filter), or to absolute angles (yaw/pitch, degrees). Yaw 0 faces +Z/south, 90 faces -X/west; pitch -90 is " +
        "straight up. Useful before placing, throwing or fighting.",
      inputSchema: {
        pos: z.array(z.number()).length(3).optional().describe("[x, y, z] to look at"),
        entity: z.string().optional().describe("entity uuid from scan_entities"),
        type: z.string().optional().describe("type/name filter; nearest match is used"),
        yaw: z.number().optional().describe("absolute yaw in degrees"),
        pitch: z.number().min(-90).max(90).optional().describe("absolute pitch in degrees"),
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
        "Moves the real player to a target position. engine 'native' (default for nearby targets) steers straight " +
        "toward the target with automatic jumps over one-block steps, stuck detection and a timeout; engine " +
        "'baritone' uses A* pathing when the Baritone mod is installed (auto-picked beyond ~48 blocks, handles " +
        "ladders, digging, bridging). Status on return: arrived / timeout / stuck. sneak keeps the shift key held " +
        "(slower, edge-safe); sprint is only honoured on open ground. The call blocks until the walk finishes — " +
        "budget timeoutTicks accordingly (default 600 = 30s, max 2400).",
      inputSchema: {
        target: z.array(z.number()).length(3).describe("[x, y, z] destination"),
        engine: z.enum(["auto", "native", "baritone"]).optional().describe("pathing engine (default auto)"),
        sprint: z.boolean().optional().describe("sprint while walking (default false)"),
        sneak: z.boolean().optional().describe("hold sneak while walking (default false)"),
        jump: z.boolean().optional().describe("allow jumping over steps (default true)"),
        arriveRadius: z.number().min(0.5).max(8).optional().describe("arrival distance in blocks (default 1.2)"),
        timeoutTicks: z.number().int().min(1).max(2400).optional().describe("tick budget (default 600 = 30s)"),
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
        "Follows an entity (mob/animal/player) for durationTicks (default 200 = 10s, max 2400), staying within " +
        "arriveRadius (default 2.5). Returns when the duration elapses (status 'duration') or the entity " +
        "disappears/despawns ('target_lost'). Use for escorting animals, chasing fleeing mobs, or shadowing a player.",
      inputSchema: {
        entity: z.string().optional().describe("entity uuid from scan_entities"),
        type: z.string().optional().describe("type/name filter; nearest match is used"),
        durationTicks: z.number().int().min(1).max(2400).optional().describe("follow duration (default 200)"),
        arriveRadius: z.number().min(1).max(16).optional().describe("keep-within distance (default 2.5)"),
        sprint: z.boolean().optional().describe("sprint when far behind (default true)"),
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
        "Melee combat against one living entity (uuid or type filter). Automatically walks into reach when " +
        "'approach' is on (default), waits for the attack-cooldown bar to charge between swings, and jumps before " +
        "striking for critical hits when 'crit' is on (default). Ends with status 'target_dead' (success), 'done' " +
        "after 'swings' swings (default 8), or 'timeout'. Guard yourself: mobs fight back — check get_survival_state.",
      inputSchema: {
        entity: z.string().optional().describe("entity uuid from scan_entities"),
        type: z.string().optional().describe("type/name filter; nearest match is used"),
        swings: z.number().int().min(1).max(64).optional().describe("max swings before stopping (default 8)"),
        approach: z.boolean().optional().describe("walk toward the target when out of reach (default true)"),
        crit: z.boolean().optional().describe("jump-crit attacks (default true)"),
        sprint: z.boolean().optional().describe("sprint while approaching (default false)"),
        timeoutTicks: z.number().int().min(1).max(600).optional().describe("tick budget (default 200)"),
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
        "Uses the held (or offhand) item the way holding right-click does: eating food, drinking potions, raising a " +
        "shield, drawing a bow or crossbow, using buckets, ender pearls, etc. Holds for 'ticks' (default 60 = 3s) " +
        "and stops early once the item finishes (food eaten, potion drunk). Select the item with manage_inventory " +
        "action 'select' first. Do not aim at a block — that is interact_block/place_block.",
      inputSchema: {
        ticks: z.number().int().min(1).max(600).optional().describe("hold duration in ticks (default 60 = 3s)"),
        hand: z.enum(["main", "offhand"]).optional().describe("which hand to use (default main)"),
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
        "Right-clicks a block in the world: open doors/trapdoors/chests, toggle levers and buttons, use crafting " +
        "tables/furnaces/beds, till soil, trade-table check, etc. face picks which side to click (default: the side " +
        "facing the player). sneak right-clicks while holding shift, which places blocks ON interactive blocks " +
        "instead of opening them. Chest/furnace screens that open are addressed via manage_inventory raw slots.",
      inputSchema: {
        pos: z.array(z.number()).length(3).describe("[x, y, z] block position"),
        face: z.enum(["north", "east", "south", "west", "up", "down"]).optional().describe("face to click"),
        sneak: z.boolean().optional().describe("hold shift while clicking (default false)"),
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
        "Places the held item as a block at an empty position, attached to a neighbouring solid block — survival " +
        "style, consuming the item. fromSlot optionally picks the hotbar slot first. face names the side the new " +
        "block attaches to ('up' = on top of the block below); default auto-picks the closest solid neighbour. " +
        "sneak avoids opening interactive blocks. Core primitive for bridging, pillaring up and sealing tunnels; " +
        "combine with look_at and walk_to for movement.",
      inputSchema: {
        pos: z.array(z.number()).length(3).describe("[x, y, z] empty target position"),
        face: z
          .enum(["north", "east", "south", "west", "up", "down"])
          .optional()
          .describe("side the block attaches to; default auto (nearest solid neighbour)"),
        fromSlot: z.number().int().min(0).max(8).optional().describe("hotbar slot to hold before placing"),
        sneak: z.boolean().optional().describe("hold shift while placing (default false)"),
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
        "Breaks one block with real survival timing: hold-attack progress, tool tier and hardness rules apply " +
        "(unlike creative setblock). autoTool:true first selects the best correct tool for the target block " +
        "(swapping it into the held hotbar slot when needed) and reports toolUsed/autoToolSwitched. Times out " +
        "when the block needs a better tool or is out of reach — pick the right tool with manage_equipment or " +
        "autoTool. The dropped item still needs to be picked up: walk_to the block position afterwards. For " +
        "digging many blocks, use repeated calls or run_build_script when you have permission.",
      inputSchema: {
        pos: z.array(z.number()).length(3).describe("[x, y, z] block position"),
        face: z.enum(["north", "east", "south", "west", "up", "down"]).optional().describe("face to dig"),
        autoTool: z.boolean().optional().describe("select the best tool for the block first (default false)"),
        timeoutTicks: z.number().int().min(1).max(1200).optional().describe("tick budget (default 400 = 20s)"),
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
        "Emergency stop for the survival toolkit: cancels the current sustained action (walk, follow, attack, dig, " +
        "use_item, craft, transfer, workstation, trade, equipment), releases all synthetic keys (including " +
        "sneak/sprint), stops Baritone pathing, aborts block digging and closes container/workstation screens " +
        "this toolkit opened (closedScreen). Instant; returns which action was cancelled, if any.",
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
