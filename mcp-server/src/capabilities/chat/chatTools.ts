import { z } from "zod";
import type { ModClient } from "../../core/modClient.js";
import { defineTool, type ToolDefinition } from "../../shared/toolkit.js";
import { ensureUsable, errorResult, textResult } from "../../shared/toolResults.js";

/**
 * Chat tools: cursor-based chat reads over the event buffer and sending public
 * or private chat. Sending reports local acceptance only — delivery and server
 * signatures are beyond the client's control.
 */

const TARGET_PATTERN = /^[A-Za-z0-9_]{1,16}$/;

export function chatToolDefinitions(mod: ModClient): ToolDefinition[] {
  return [
    defineTool({
      name: "read_chat",
      title: "Read chat",
      summary: "Recent player chat (and optional system messages) with cursor-based incremental reads.",
      description:
        "Read recent chat messages (newest last). Pass nextCursor as `since` for incremental reads.",
      inputSchema: {
        since: z.string().optional().describe("Cursor from previous call"),
        limit: z.number().int().min(1).max(200).optional().describe("Max messages (default 50)"),
        includeSystem: z.boolean().optional().describe("Include system messages (default false)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const types = args.includeSystem ? (["chat", "system"] as const) : (["chat"] as const);
          const result = await mod.readEvents({
            since: args.since,
            types: [...types],
            limit: args.limit,
          });
          return textResult(result);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "send_chat",
      title: "Send chat",
      summary: "Send a public chat message, or a private message with target.",
      description:
        "Send a public chat message, or whisper a player with target. Single line, max 256 chars; use run_command for '/' commands.",
      inputSchema: {
        message: z.string().min(1).max(256).describe("Single-line message (no leading '/')"),
        target: z
          .string()
          .regex(TARGET_PATTERN, "target must be a player name ([A-Za-z0-9_]{1,16})")
          .optional()
          .describe("Recipient player name for /msg"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const message = args.message.trim();
          if (!message) {
            return errorResult("message is empty");
          }
          if (message.includes("\n") || message.includes("\r")) {
            return errorResult("message must be a single line");
          }
          if (message.startsWith("/")) {
            return errorResult("send_chat sends chat, not commands; use run_command for '/' commands");
          }
          const result = await mod.sendChat(message, args.target);
          return textResult({
            ...result,
            note: "accepted only means the client sent it; delivery is not guaranteed",
          });
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),
  ];
}
