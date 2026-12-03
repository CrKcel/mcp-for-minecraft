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
        "Reads recent chat from the MCP server's bounded event buffer, newest last. Pass nextCursor from a " +
        "previous call as `since` to fetch only newer messages, or omit it for the most recent ones. With " +
        "includeSystem:true system/command-feedback messages are included (system events also carry `visible:` " +
        "false entries when run_command hid them from the player). Each chat event has text (display form), " +
        "content (raw signed content when available), sender {name, uuid} or null (unsigned/plugin messages), " +
        "and signed. The result includes nextCursor, continuous and gaps for loss detection.",
      inputSchema: {
        since: z.string().optional().describe("cursor from a previous result; returns strictly newer messages"),
        limit: z.number().int().min(1).max(200).optional().describe("max messages (default 50)"),
        includeSystem: z.boolean().optional().describe("also include system/feedback messages (default false)"),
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
        "Sends a chat message as the player. Without target it is a public chat message (signed by the vanilla " +
        "client); with target it becomes a private message (/msg). The message must be a single line of at most " +
        "256 characters; a leading '/' is rejected — use run_command for commands. accepted:true only means the " +
        "client handed the message to the connection; it does not prove delivery, target presence or server " +
        "acceptance. Your own message is echoed back through the normal chat/system capture, not synthesized " +
        "locally.",
      inputSchema: {
        message: z.string().min(1).max(256).describe("message text, single line, no leading '/'"),
        target: z
          .string()
          .regex(TARGET_PATTERN, "target must be a player name ([A-Za-z0-9_]{1,16})")
          .optional()
          .describe("player name to message privately"),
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
