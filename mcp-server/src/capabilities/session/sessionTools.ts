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
 * toolkit. The mod refuses world-entry ops while a world is loaded, so eager
 * clients get a clear error instead of a broken flow.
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
      "World joined. Call get_status to unlock the building toolkit (and the survival toolkit in survival-family " +
      "game modes).";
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
      name: "list_worlds",
      title: "List save games",
      summary: "Singleplayer saves with mode, version, last-played and health flags.",
      description:
        "List singleplayer saves (newest first) with levelId, name, mode, version, and compatibility flags.",
      audience: "menu",
      inputSchema: {},
      async handler() {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const result = await mod.session<ListSavesResult>({ op: "listSaves" }, 30000);
          return textResult(result);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "create_world",
      title: "Create and enter a new world",
      summary: "Creates a fresh singleplayer world from a vanilla preset and waits for it to load.",
      description:
        "Create a new singleplayer world and wait until it loads. Title screen only (call leave_world first if in-world).",
      audience: "menu",
      inputSchema: {
        name: z.string().min(1).max(32).describe("World display name"),
        worldType: z.enum(WORLD_TYPES).optional().describe("World preset (default normal)"),
        gameType: z.enum(GAME_TYPES).optional().describe("Game mode (default creative; overridden by hardcore)"),
        hardcore: z.boolean().optional().describe("Hardcore mode (default false)"),
        difficulty: z.enum(DIFFICULTIES).optional().describe("Difficulty (default normal)"),
        allowCommands: z.boolean().optional().describe("Allow commands (default true)"),
        seed: z.string().optional().describe("Number or text seed (omit for random)"),
        generateStructures: z.boolean().optional().describe("Generate structures (default true)"),
        bonusChest: z.boolean().optional().describe("Spawn bonus chest (default false)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const started = await mod.session<SessionActionResult>({ op: "createWorld", ...args });
          return await joinResult(mod, started, sessionWaitConfig.joinWaitMs, {
            worldType: args.worldType ?? "normal",
          });
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "open_world",
      title: "Open an existing save",
      summary: "Enters an existing singleplayer save by folder id (or display name).",
      description:
        "Open an existing singleplayer save by levelId or display name and wait until it loads. Title screen only.",
      audience: "menu",
      inputSchema: {
        levelId: z.string().min(1).optional().describe("Save folder id from list_worlds"),
        name: z.string().min(1).optional().describe("Display name (used if levelId is omitted)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          let levelId = args.levelId;
          if (!levelId) {
            const listing = await mod.session<ListSavesResult>({ op: "listSaves" }, 30000);
            const wanted = (args.name ?? "").trim().toLowerCase();
            const match = listing.saves.find((save) => save.name.toLowerCase() === wanted && !save.disabled)
              ?? listing.saves.find((save) => save.name.toLowerCase().includes(wanted) && !save.disabled);
            if (!match) {
              return errorResult(
                `no save named '${args.name}' (available: ${listing.saves.map((s) => s.levelId).join(", ") || "none"})`,
              );
            }
            levelId = match.levelId;
          }
          const started = await mod.session<SessionActionResult>({ op: "openSave", levelId });
          return await joinResult(mod, started, sessionWaitConfig.joinWaitMs, {});
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "connect_server",
      title: "Connect to a multiplayer server",
      summary: "Joins a multiplayer server by address.",
      description:
        "Connect to a multiplayer server (host or host:port) and wait until joined. Title screen only.",
      audience: "menu",
      inputSchema: {
        address: z.string().min(1).describe('Server address, e.g. "127.0.0.1:25565"'),
        name: z.string().optional().describe("Display name (default: address)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const started = await mod.session<SessionActionResult>({ op: "connectServer", ...args });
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
        "Save and leave the current world, returning to the title screen. Call get_status afterwards to switch tools.",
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
              "Back at the title screen. Call get_status to re-enable the world-session tools " +
              "(list_worlds/create_world/open_world/connect_server).";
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
