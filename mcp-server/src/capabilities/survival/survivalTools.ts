import { z } from "zod";
import type { ModClient } from "../../core/modClient.js";
import { defineTool, type ToolDefinition } from "../../shared/toolkit.js";
import { ensureUsable, errorResult, textResult } from "../../shared/toolResults.js";
import type {
  EquipmentResult,
  EquipmentStateResult,
  PlayerState,
  SurvivalActionResult,
  SurvivalInventory,
} from "../../core/protocol.js";
import { containerToolDefinitions } from "./containerTools.js";
import { craftToolDefinitions } from "./craftTools.js";
import { slotRef, TICK_MS, timeoutForTicks } from "./survivalShared.js";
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
 * adventure); it is disclosed automatically while the player is in such a mode,
 * and hidden in creative/spectator, where the building toolkit is the right one.
 * stop_actions stays registered in every mode so a running action can always be
 * cancelled after a mid-action /gamemode switch.
 */

const face = z.enum(["north", "east", "south", "west", "up", "down"]);
const equipSlot = z.enum(["head", "chest", "legs", "feet", "offhand", "main"]);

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
      name: "manage_inventory",
      title: "Manage inventory & equipment",
      summary: "List inventory/equipment, manipulate slots (select/swap/move/drop), equip/unequip gear, or auto-pick best armor/tool/weapon.",
      description:
        "List inventory (action:'list', default) or run slot actions (select/swap/move/drop/dropAll), " +
        "or manage equipment (equipment/equip/unequip/best for armor, tool, or weapon).",
      inputSchema: {
        action: z
          .enum(["list", "select", "swap", "move", "drop", "dropAll", "equipment", "equip", "unequip", "best"])
          .optional()
          .describe("Action (default list)"),
        slot: z
          .union([slotRef, equipSlot])
          .optional()
          .describe("select: hotbar 0-8; swap/move/drop: source slot; equip/unequip: head/chest/legs/feet/offhand/main"),
        to: z.number().int().min(0).max(8).optional().describe("swap: target hotbar 0-8"),
        count: z.number().int().min(1).max(64).optional().describe("drop: 1 for single item, omit for full stack"),
        item: z.string().optional().describe("dropAll/equip: item id"),
        mode: z.enum(["armor", "tool", "weapon"]).optional().describe("best: category to optimize"),
        targetBlock: z.string().optional().describe("best tool: block id"),
        targetPos: z.array(z.number()).length(3).optional().describe("best tool: block [x,y,z]"),
        targetEntity: z.string().optional().describe("Reserved"),
        dryRun: z.boolean().optional().describe("equip/unequip/best: preview without clicking"),
        timeoutTicks: z
          .number()
          .int()
          .min(20)
          .max(300)
          .optional()
          .describe("equip/unequip/best: timeout in ticks (default 200)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const action = args.action ?? "list";
          if (action === "list") {
            const result = await mod.survival<{ inventory: SurvivalInventory }>({ op: "inventory" }, 20000);
            return textResult(result.inventory);
          }
          if (action === "equipment") {
            const state = await mod.survival<EquipmentStateResult>({ op: "equipmentState" }, 15000);
            return textResult(state);
          }
          if (action === "equip" || action === "unequip" || action === "best") {
            if (action === "best" && args.mode === undefined) {
              return errorResult("'mode' is required for manage_inventory action 'best'");
            }
            if (
              action === "best" &&
              args.mode === "tool" &&
              args.targetBlock === undefined &&
              args.targetPos === undefined
            ) {
              return errorResult("best tool needs 'targetBlock' or 'targetPos'");
            }
            const payload: Record<string, unknown> = { op: "equipmentAction", action };
            for (const key of [
              "item",
              "slot",
              "mode",
              "targetBlock",
              "targetPos",
              "targetEntity",
              "dryRun",
              "timeoutTicks",
            ] as const) {
              if (args[key] !== undefined) {
                payload[key] = args[key];
              }
            }
            const result = await mod.survival<EquipmentResult>(payload, timeoutForTicks(args.timeoutTicks, 200));
            return textResult(result);
          }
          if (action !== "select" && action !== "dropAll" && args.slot === undefined) {
            return errorResult("'slot' is required for swap/move/drop");
          }
          const payload: Record<string, unknown> = { op: "inventoryAction", action };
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
      name: "move",
      title: "Aim, walk, or follow",
      summary: "Aim at a target/angles, walk to coordinates (native or Baritone), or follow an entity.",
      description:
        "Control player movement and aim: aim view (action:'look'), walk to [x,y,z] (action:'walk', native or Baritone), or follow an entity (action:'follow').",
      inputSchema: {
        action: z.enum(["look", "walk", "follow"]).describe("Movement or aim action"),
        pos: z.array(z.number()).length(3).optional().describe("look: target [x,y,z]"),
        yaw: z.number().optional().describe("look: yaw in degrees (0=+Z, 90=-X)"),
        pitch: z.number().min(-90).max(90).optional().describe("look: pitch in degrees (-90=up)"),
        target: z.array(z.number()).length(3).optional().describe("walk: destination [x,y,z]"),
        engine: z.enum(["auto", "native", "baritone"]).optional().describe("walk: pathing engine (default auto)"),
        sneak: z.boolean().optional().describe("walk: sneak (default false)"),
        jump: z.boolean().optional().describe("walk: auto-jump 1-block steps (default true)"),
        timeoutTicks: z.number().int().min(1).max(2400).optional().describe("walk: timeout in ticks (default 600)"),
        entity: z.string().optional().describe("look/follow: entity uuid"),
        type: z.string().optional().describe("look/follow: entity type/name substring (nearest)"),
        durationTicks: z.number().int().min(1).max(2400).optional().describe("follow: duration in ticks (default 200)"),
        arriveRadius: z
          .number()
          .min(0.5)
          .max(16)
          .optional()
          .describe("walk/follow: arrival distance (default 1.2 walk, 2.5 follow)"),
        sprint: z.boolean().optional().describe("walk/follow: sprint (default false walk, true follow)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          if (args.action === "look") {
            const payload: Record<string, unknown> = { op: "look" };
            for (const key of ["pos", "entity", "type", "yaw", "pitch"] as const) {
              if (args[key] !== undefined) {
                payload[key] = args[key];
              }
            }
            const result = await mod.survival<SurvivalActionResult>(payload, 15000);
            return textResult(result);
          }
          if (args.action === "walk") {
            if (args.target === undefined) {
              return errorResult("'target' is required for move action 'walk'");
            }
            const payload: Record<string, unknown> = { op: "walk", target: args.target };
            for (const key of ["engine", "sprint", "sneak", "jump", "arriveRadius", "timeoutTicks"] as const) {
              if (args[key] !== undefined) {
                payload[key] = args[key];
              }
            }
            const timeoutMs = (args.timeoutTicks ?? 600) * TICK_MS + 10000;
            const result = await mod.survival<SurvivalActionResult>(payload, timeoutMs);
            return textResult(result);
          }
          // follow
          const payload: Record<string, unknown> = { op: "follow" };
          for (const key of ["entity", "type", "durationTicks", "arriveRadius", "sprint"] as const) {
            if (args[key] !== undefined) {
              payload[key] = args[key];
            }
          }
          const timeoutMs = (args.durationTicks ?? 200) * TICK_MS + 10000;
          const result = await mod.survival<SurvivalActionResult>(payload, timeoutMs);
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
      name: "block_action",
      title: "Interact, place, or dig block",
      summary: "Right-click a block, place the held block, or survival-dig a block.",
      description:
        "Perform a block action at [x,y,z]: right-click (action:'interact'), place held block (action:'place'), or mine with survival timing (action:'dig').",
      inputSchema: {
        action: z.enum(["interact", "place", "dig"]).describe("Block action"),
        pos: z.array(z.number()).length(3).describe("Block [x,y,z] (empty target for place)"),
        face: face.optional().describe("Face to click, dig, or support against"),
        sneak: z.boolean().optional().describe("interact/place: hold sneak (default false)"),
        fromSlot: z.number().int().min(0).max(8).optional().describe("place: hotbar slot to select first"),
        autoTool: z.boolean().optional().describe("dig: auto-select best tool (default false)"),
        timeoutTicks: z.number().int().min(1).max(1200).optional().describe("dig: timeout in ticks (default 400)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          if (args.action === "interact") {
            const payload: Record<string, unknown> = { op: "interactBlock", pos: args.pos };
            if (args.face !== undefined) {
              payload.face = args.face;
            }
            if (args.sneak !== undefined) {
              payload.sneak = args.sneak;
            }
            const result = await mod.survival<SurvivalActionResult>(payload, 15000);
            return textResult(result);
          }
          if (args.action === "place") {
            const payload: Record<string, unknown> = { op: "place", pos: args.pos };
            for (const key of ["face", "fromSlot", "sneak"] as const) {
              if (args[key] !== undefined) {
                payload[key] = args[key];
              }
            }
            const result = await mod.survival<SurvivalActionResult>(payload, 15000);
            return textResult(result);
          }
          // dig
          const payload: Record<string, unknown> = { op: "dig", pos: args.pos };
          for (const key of ["face", "autoTool", "timeoutTicks"] as const) {
            if (args[key] !== undefined) {
              payload[key] = args[key];
            }
          }
          const timeoutMs = (args.timeoutTicks ?? 400) * TICK_MS + 10000;
          const result = await mod.survival<SurvivalActionResult>(payload, timeoutMs);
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

  // Domain tool modules are inserted before move so the public order matches
  // the docs: inventory/equipment → recipes/craft → containers → workstations → trading → movement/combat/blocks.
  const craft = craftToolDefinitions(mod);
  const containers = containerToolDefinitions(mod);
  const workstations = workstationToolDefinitions(mod);
  const trade = tradeToolDefinitions(mod);
  const moveIndex = core.findIndex((tool) => tool.name === "move");
  const definitions =
    moveIndex < 0
      ? [...core, ...craft, ...containers, ...workstations, ...trade]
      : [...core.slice(0, moveIndex), ...craft, ...containers, ...workstations, ...trade, ...core.slice(moveIndex)];

  // Everything except stop_actions is only disclosed in survival-family modes;
  // stop_actions keeps audience "always" (see the module comment).
  return definitions.map((tool) => ({
    ...tool,
    audience: tool.audience ?? "survival",
  })) as ToolDefinition[];
}
