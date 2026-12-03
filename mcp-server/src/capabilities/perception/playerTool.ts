import { z } from "zod";
import type { ModClient } from "../../core/modClient.js";
import { defineTool, type ToolDefinition } from "../../shared/toolkit.js";
import { ensureUsable, errorResult, requireInWorld, textResult } from "../../shared/toolResults.js";

export function playerToolDefinitions(mod: ModClient): ToolDefinition[] {
  return [
  defineTool({
    name: "get_player_state",
    title: "Get player state",
    summary: "Player position, dimension, permission, job progress and undo depth.",
    description:
      "Position, dimension, view angles, game mode, permission level, pause/focus state, FOV/aspect, " +
      "active placement strategy, job progress and undo depth.",
    inputSchema: {},
    async handler() {
      try {
        const notReady = await ensureUsable(mod);
        if (notReady) {
          return errorResult(notReady);
        }
        return textResult(await mod.getPlayerState());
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
      "Execute a Minecraft command as the player and return its feedback without showing it in the player's chat. " +
      "A leading slash is optional. In singleplayer the command runs on the integrated server and returns success, " +
      "the command result code, and captured feedback. On a multiplayer server the command is sent to the server " +
      "and system-chat feedback is hidden and collected for a short window (waitTicks); result codes are unavailable " +
      "there and unrelated system messages in that window are hidden too. Commands that send player chat themselves " +
      "may still be visible. Normal permission checks apply. Examples: \"time set day\", " +
      "\"give @s minecraft:stone 64\", \"execute at @s run setblock ~ ~-1 ~ minecraft:gold_block\".",
    inputSchema: {
      command: z.string().describe("Command without the leading slash, e.g. \"time set day\""),
      waitTicks: z
        .number()
        .int()
        .min(1)
        .max(200)
        .optional()
        .describe("Multiplayer only: how many ticks to hide and collect system-chat feedback (default 10)"),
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
