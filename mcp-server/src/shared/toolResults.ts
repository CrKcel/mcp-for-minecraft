import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { ModClient } from "../core/modClient.js";
import type { PlayerState } from "../core/protocol.js";

/**
 * Shared tool-result and guard helpers used by every tool module (world build /
 * query toolkit, session toolkit, survival toolkit). Kept in one place instead
 * of copy-pasted per module.
 */

export const textResult = (value: unknown): CallToolResult => ({
  content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
});

export const errorResult = (message: string): CallToolResult => ({
  isError: true,
  content: [{ type: "text", text: message }],
});

export function requireWorld(player: PlayerState): string | null {
  if (!player.inWorld) {
    return "Not in a world. Join a singleplayer world or a server first.";
  }
  if (!player.singleplayer && (player.opLevel ?? 0) < 2) {
    return "This mod needs op level 2 on a server to build; on singleplayer the integrated server is used directly.";
  }
  return null;
}

export function requireInWorld(player: PlayerState): string | null {
  if (!player.inWorld) {
    return "Not in a world. Join a world first.";
  }
  return null;
}

export async function ensureUsable(mod: ModClient): Promise<string | null> {
  await mod.ensureConnected();
  return mod.compatibilityError;
}
