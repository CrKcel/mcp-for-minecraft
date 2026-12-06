import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { ModClient } from "../../core/modClient.js";
import { defineTool, type ToolDefinition } from "../../shared/toolkit.js";
import { ensureUsable, errorResult, textResult } from "../../shared/toolResults.js";
import type { ListSavesResult, PlayerState, SessionActionResult } from "../../core/protocol.js";

/**
 * World-session tools. They act while NO world is loaded (title screen): listing
 * saves, creating new worlds from the vanilla presets, opening existing saves
 * and connecting to multiplayer servers. leave_world is the in-world
 * counterpart that saves and quits back to the title screen, so together the
 * toolkit can switch between worlds without a human at the mouse.
 *
 * Disclosure: the four menu tools form their own group, enabled while the game
 * is connected but not in a world; leave_world belongs to the in-world build
 * toolkit. The group follows the live game state automatically (see
 * DisclosureController), so no manual unlock call is needed. The mod refuses
 * world-entry ops while a world is loaded, so eager clients get a clear error
 * instead of a broken flow.
 */

/** How long the tools wait for the game to finish loading/joining after the mod acked; overridable for tests. */
export const sessionWaitConfig = {
  joinWaitMs: 60_000,
  connectWaitMs: 45_000,
  leaveWaitMs: 30_000,
  pollIntervalMs: 2000,
};

const NOT_JOINED_HINT =
  "The world was not joined within the wait window. The game may still be loading, or an error/version " +
  "screen is open in the game window. Call get_status to re-check.";

interface JoinOutcome {
  joined: boolean;
  player?: PlayerState;
  error?: string;
}

/**
 * Polls playerState until a world is loaded. Create/open/connect on the mod
 * side only start the vanilla async flow, so the wait happens here; the loop
 * swallows transient errors (the game reloads resources during world load) and
 * reports the last error instead of throwing mid-join.
 */
async function waitForWorld(
  mod: ModClient,
  timeoutMs: number,
  intervalMs = sessionWaitConfig.pollIntervalMs,
): Promise<JoinOutcome> {
  const deadline = Date.now() + timeoutMs;
  let lastError: string | undefined;
  for (;;) {
    let player: PlayerState | null = null;
    try {
      player = await mod.getPlayerState();
    } catch (error) {
      lastError = (error as Error).message;
    }
    if (player?.inWorld) {
      return { joined: true, player };
    }
    if (Date.now() >= deadline) {
      return { joined: false, error: lastError };
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

function playerSummary(player: PlayerState): Record<string, unknown> {
  return {
    gameMode: player.gameMode ?? (player.creative ? "creative" : player.spectator ? "spectator" : "survival"),
    singleplayer: player.singleplayer,
    dimension: player.dimension,
    strategy: player.strategy,
  };
}

async function joinResult(
  mod: ModClient,
  started: SessionActionResult,
  timeoutMs: number,
  context: Record<string, unknown>,
): Promise<CallToolResult> {
  const outcome = await waitForWorld(mod, timeoutMs);
  const result: Record<string, unknown> = { ...started, ...context, joined: outcome.joined };
  if (outcome.joined) {
    result.player = playerSummary(outcome.player!);
    result.hint =
      "World joined. The building toolkit (and the survival toolkit in survival-family game modes) switches " +
      "in automatically.";
  } else {
    result.hint = NOT_JOINED_HINT;
    if (outcome.error) {
      result.lastError = outcome.error;
    }
  }
  return textResult(result);
}

const WORLD_TYPES = ["normal", "flat", "large_biomes", "amplified"] as const;
const GAME_TYPES = ["survival", "creative", "adventure", "spectator"] as const;
const DIFFICULTIES = ["peaceful", "easy", "normal", "hard"] as const;

export function sessionToolDefinitions(mod: ModClient): ToolDefinition[] {
  return [
    defineTool({
      name: "manage_session",
      title: "Manage world session",
      summary: "Title-screen session control: list saves, create/open a world, or connect to a server.",
      description:
        "Title-screen session control (call leave_world first if in-world): list singleplayer saves, create or open a world, or connect to a server.",
      audience: "menu",
      inputSchema: {
        action: z.enum(["list", "create", "open", "connect"]).describe("Session action"),
        name: z
          .string()
          .min(1)
          .max(32)
          .optional()
          .describe("create: world name; open: display name fallback; connect: display name"),
        levelId: z.string().min(1).optional().describe("open: save folder id from list"),
        address: z.string().min(1).optional().describe('connect: server address, e.g. "127.0.0.1:25565"'),
        worldType: z.enum(WORLD_TYPES).optional().describe("create: world preset (default normal)"),
        gameType: z
          .enum(GAME_TYPES)
          .optional()
          .describe("create: game mode (default creative; overridden by hardcore)"),
        hardcore: z.boolean().optional().describe("create: hardcore mode (default false)"),
        difficulty: z.enum(DIFFICULTIES).optional().describe("create: difficulty (default normal)"),
        allowCommands: z.boolean().optional().describe("create: allow commands (default true)"),
        seed: z.string().optional().describe("create: number or text seed (omit for random)"),
        generateStructures: z.boolean().optional().describe("create: generate structures (default true)"),
        bonusChest: z.boolean().optional().describe("create: spawn bonus chest (default false)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          if (args.action === "list") {
            const result = await mod.session<ListSavesResult>({ op: "listSaves" }, 30000);
            return textResult(result);
          }
          if (args.action === "create") {
            if (!args.name) {
              return errorResult("'name' is required for manage_session action 'create'");
            }
            const payload: Record<string, unknown> = { op: "createWorld", name: args.name };
            for (const key of [
              "worldType",
              "gameType",
              "hardcore",
              "difficulty",
              "allowCommands",
              "seed",
              "generateStructures",
              "bonusChest",
            ] as const) {
              if (args[key] !== undefined) {
                payload[key] = args[key];
              }
            }
            const started = await mod.session<SessionActionResult>(payload);
            return await joinResult(mod, started, sessionWaitConfig.joinWaitMs, {
              worldType: args.worldType ?? "normal",
            });
          }
          if (args.action === "open") {
            let levelId = args.levelId;
            if (!levelId) {
              if (!args.name) {
                return errorResult("provide 'levelId' or 'name' for manage_session action 'open'");
              }
              const listing = await mod.session<ListSavesResult>({ op: "listSaves" }, 30000);
              const wanted = args.name.trim().toLowerCase();
              const match =
                listing.saves.find((save) => save.name.toLowerCase() === wanted && !save.disabled) ??
                listing.saves.find((save) => save.name.toLowerCase().includes(wanted) && !save.disabled);
              if (!match) {
                return errorResult(
                  `no save named '${args.name}' (available: ${listing.saves.map((s) => s.levelId).join(", ") || "none"})`,
                );
              }
              levelId = match.levelId;
            }
            const started = await mod.session<SessionActionResult>({ op: "openSave", levelId });
            return await joinResult(mod, started, sessionWaitConfig.joinWaitMs, {});
          }
          // connect
          if (!args.address) {
            return errorResult("'address' is required for manage_session action 'connect'");
          }
          const payload: Record<string, unknown> = { op: "connectServer", address: args.address };
          if (args.name !== undefined) {
            payload.name = args.name;
          }
          const started = await mod.session<SessionActionResult>(payload);
          return await joinResult(mod, started, sessionWaitConfig.connectWaitMs, {});
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "leave_world",
      title: "Save and quit to title",
      summary: "Saves the current world and returns to the title screen.",
      description:
        "Save and leave the current world, returning to the title screen. Tools switch to the session toolkit automatically.",
      inputSchema: {},
      async handler() {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const result = await mod.session<SessionActionResult>({ op: "leaveWorld" }, 15000);
          // The exit flow shows the saving screen; wait until the client is really out.
          const outcome = await waitForWorldExit(mod, sessionWaitConfig.leaveWaitMs);
          const response: Record<string, unknown> = { ...result, left: outcome.left };
          if (outcome.left) {
            response.hint =
              "Back at the title screen. manage_session switches in automatically.";
          } else {
            response.hint = "The world exit did not complete within the wait window; call get_status to re-check.";
          }
          return textResult(response);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),
  ];
}

/** Counterpart of waitForWorld: polls until the client has left the world. */
async function waitForWorldExit(
  mod: ModClient,
  timeoutMs: number,
  intervalMs = sessionWaitConfig.pollIntervalMs,
): Promise<{ left: boolean }> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let left = false;
    try {
      left = !(await mod.getPlayerState()).inWorld;
    } catch {
      // transient errors during teardown are fine; keep polling
    }
    if (left) {
      return { left: true };
    }
    if (Date.now() >= deadline) {
      return { left: false };
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}
