import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ModClient } from "../../core/modClient.js";
import { survivalToolkitActive } from "../survival/survivalTools.js";
import { textResult } from "../../shared/toolResults.js";
import type { PlayerState } from "../../core/protocol.js";
import { describeWorldTools } from "../register.js";

const OFFLINE_HINT =
  "Minecraft is not reachable. Start the game with the mcp-for-minecraft mod, enter a world, " +
  "then call get_status again.";

export function registerStatusTool(
  server: McpServer,
  mod: ModClient,
  enableWorldTools: (player: PlayerState | null) => void,
  eagerTools = false,
  resyncTools: () => boolean = () => false,
): void {
  server.registerTool(
"get_status",
{
  title: "Get bridge status",
  description: eagerTools
    ? "Checks whether Minecraft is running and whether a world is loaded. " +
      "All tools are registered at startup, so no unlocking step is needed; this only reports readiness. " +
      "Pass resync:true to re-send the tool-list change notification if a client shows a stale tool list."
    : "Call this first. Checks whether Minecraft is running and whether a world is loaded. With a world " +
      "loaded it enables the building tools (plus the survival toolkit in survival-family game modes); at " +
      "the title screen it instead enables the world-session tools (list_worlds/create_world/open_world/" +
      "connect_server) so the agent can enter a world by itself. Call it again whenever the game state " +
      "changes. Building tools stay registered after the first unlock; if they are missing from the client's " +
      "tool list (for example after a pause or a bridge reconnect), pass resync:true to re-send " +
      "notifications/tools/list_changed and make the client refetch tools/list.",
  inputSchema: {
    resync: z
      .boolean()
      .optional()
      .describe(
        "Re-send notifications/tools/list_changed so the MCP client refetches the tool list; use when build " +
          "tools are unexpectedly missing",
      ),
  },
},
async (args) => {
  const status: Record<string, unknown> = {
    connected: false,
    inWorld: false,
    toolsEnabled: eagerTools,
    toolMode: eagerTools ? "eager" : "progressive",
  };
  try {
    await mod.ensureConnected();
    status.connected = true;
    status.protocol = mod.protocol;
    status.bridge = mod.info;
    status.lastError = mod.error;
    status.reconnect = mod.reconnectInfo;
    if (mod.compatibilityError) {
      status.protocolError = mod.compatibilityError;
    }
    const player = await mod.getPlayerState();
    status.player = player;
    status.inWorld = player.inWorld;
    if (!player.inWorld) {
      enableWorldTools(null);
      status.toolsEnabled = true;
      status.menuToolkit = "enabled";
      status.tools = describeWorldTools(mod, { menuOnly: true });
      status.hint =
        "Minecraft is running at the title screen. The world-session tools above are now enabled: list_worlds " +
        "lists saves, create_world makes a new one (adjustable world type), open_world enters an existing save, " +
        "connect_server joins multiplayer. Once a world is joined, call get_status again to switch to the " +
        "building tools; leave_world returns here.";
      if (args.resync) {
        status.toolListResynced = resyncTools();
      }
      return textResult(status);
    }
    status.menuToolkit = "hidden";
    const gameMode = player.gameMode
      ?? (player.creative ? "creative" : player.spectator ? "spectator" : "survival");
    const survivalActive = survivalToolkitActive(player);
    enableWorldTools(player);
    status.toolsEnabled = true;
    status.gameMode = gameMode;
    status.survivalToolkit = eagerTools || survivalActive ? "enabled" : "hidden";
    const warnings: string[] = [];
    if (!player.singleplayer && (player.opLevel ?? 0) < 2) {
      warnings.push(
        "Building on a server requires op level 2; run_build_script/edit_terrain will instead export a " +
          "Litematica (投影) .litematic projection file the player can preview or hand-build.",
      );
    }
    if (player.paused || player.serverPaused) {
      warnings.push(
        "Singleplayer is paused. Build jobs and screenshots temporarily resume the integrated server; " +
          "world reads are server-authoritative.",
      );
    } else if (player.windowActive === false) {
      warnings.push(
        "The game window is not focused. MCP work keeps the server running, but rendering may be throttled.",
      );
    }
    if (player.pauseSuppressed) {
      warnings.push(
        "Focus-loss pause is temporarily suppressed while MCP work is active; it will be restored automatically.",
      );
    }
    if (mod.compatibilityError) {
      warnings.push(mod.compatibilityError);
    }
    if (mod.error) {
      warnings.push(`Last bridge error: ${mod.error}`);
    }
    if (warnings.length > 0) {
      status.warning = warnings.join(" ");
    }
    status.tools = describeWorldTools(mod, { survival: eagerTools || survivalActive });
    if (eagerTools) {
      status.hint =
        `All tools are registered (game mode: ${gameMode}); the survival toolkit is meant for ` +
        "survival/adventure play.";
    } else if (survivalActive) {
      status.hint =
        `The tools listed above are now enabled; the survival toolkit matches game mode ${gameMode}. ` +
        "Switching game mode takes effect on the next get_status call (stop_actions stays available meanwhile).";
    } else {
      status.hint =
        `The tools listed above are now enabled for ${gameMode} play. The survival toolkit (movement, combat, ` +
        "inventory, digging) is hidden in this game mode; switch to survival (/gamemode survival) and call " +
        "get_status again to unlock it.";
    }
    if (args.resync) {
      status.toolListResynced = resyncTools();
    }
    return textResult(status);
  } catch (error) {
    status.error = (error as Error).message;
    status.lastError = mod.error;
    status.reconnect = mod.reconnectInfo;
    status.hint = OFFLINE_HINT;
    if (args.resync) {
      // The game may be unreachable while the client still holds a stale tool list;
      // re-sending the notification is harmless and lets it refetch.
      status.toolListResynced = resyncTools();
    }
    return textResult(status);
  }
},
  );
}
