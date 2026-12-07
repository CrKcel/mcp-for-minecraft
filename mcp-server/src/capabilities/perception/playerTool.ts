import { z } from "zod";
import type { ModClient } from "../../core/modClient.js";
import type { SurvivalState } from "../../core/protocol.js";
import { defineTool, type ToolDefinition } from "../../shared/toolkit.js";
import { ensureUsable, errorResult, requireInWorld, textResult } from "../../shared/toolResults.js";
import { survivalToolkitActive } from "../survival/survivalTools.js";

export function playerToolDefinitions(mod: ModClient): ToolDefinition[] {
  return [
  defineTool({
    name: "get_player_state",
    title: "Get player state",
    summary: "Player position, dimension, mode, job progress, undo depth, and survival vitals.",
    description:
      "Return player position, view angles, dimension, game mode, permissions, job progress, undo depth, and (in survival or with includeVitals) vitals, active action, and open menu.",
    inputSchema: {
      includeVitals: z
        .boolean()
        .optional()
        .describe("Include survival vitals, active action, and open menu (default: true in survival/adventure)"),
    },
    async handler(args) {
      try {
        const notReady = await ensureUsable(mod);
        if (notReady) {
          return errorResult(notReady);
        }
        const player = await mod.getPlayerState();
        const wantVitals = player.inWorld && (args.includeVitals ?? survivalToolkitActive(player));
        if (wantVitals) {
          try {
            const survival = await mod.survival<SurvivalState>({ op: "state" }, 15000);
            return textResult({ ...player, survival });
          } catch (error) {
            if (args.includeVitals === true) {
              throw error;
            }
          }
        }
        return textResult(player);
      } catch (error) {
        return errorResult((error as Error).message);
      }
    },
  }),

  defineTool({
    name: "run_command",
    title: "Run command in game",
    summary: "Run a Minecraft command as the player and capture its feedback.",
    description:
      "Execute a Minecraft command as the player and return its feedback (leading '/' optional). " +
      "Do not use /tp to move the player for creative building unless the user explicitly asks.",
    inputSchema: {
      command: z.string().describe('Command text, e.g. "time set day"'),
      waitTicks: z
        .number()
        .int()
        .min(1)
        .max(200)
        .optional()
        .describe("Multiplayer: ticks to collect chat feedback (default 10)"),
    },
    async handler(args) {
      try {
        const notReady = await ensureUsable(mod);
        if (notReady) {
          return errorResult(notReady);
        }
        const player = await mod.getPlayerState();
        const worldError = requireInWorld(player);
        if (worldError) {
          return errorResult(worldError);
        }
        const result = await mod.runCommand(args.command, args.waitTicks);
        const hints: string[] = [];
        if (player.jobActive) {
          hints.push("A build job is running; commands that change blocks may conflict with it.");
        }
        if (result.source === "client" && result.messages.length === 0) {
          hints.push(
            "No chat feedback arrived within the capture window. The server may not reply to this command, " +
              "or it replied later; retry with a larger waitTicks.",
          );
        }
        const response = hints.length > 0 ? { ...result, hint: hints.join(" ") } : result;
        return textResult(response);
      } catch (error) {
        return errorResult((error as Error).message);
      }
    },
  }),
  ];
}
