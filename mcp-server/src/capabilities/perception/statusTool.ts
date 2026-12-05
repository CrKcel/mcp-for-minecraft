import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ModClient } from "../../core/modClient.js";
import { survivalToolkitActive } from "../survival/survivalTools.js";
import { textResult } from "../../shared/toolResults.js";
import type { PlayerState } from "../../core/protocol.js";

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
    ? "Check Minecraft connection, world state, and game mode."
    : "Check Minecraft connection, world state, and game mode, and enable the tools for the current state. " +
      "Call first and after switching worlds or game modes.",
  inputSchema: {
    resync: z
      .boolean()
      .optional()
      .describe("Re-send tool list update notification if tools are missing"),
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
      status.hint =
        "At title screen. World-session tools (list_worlds, create_world, open_world, connect_server) are enabled; " +
        "call get_status again after joining a world.";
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
    status.creativeToolkit = eagerTools || !survivalActive ? "enabled" : "hidden";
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
    if (eagerTools) {
      status.hint = `All tools are enabled (game mode: ${gameMode}).`;
    } else if (survivalActive) {
      status.hint =
        `World and survival tools are enabled (game mode: ${gameMode}). Creative build tools are hidden; ` +
        "switch with /gamemode creative and call get_status to enable them.";
    } else {
      status.hint =
        `World and creative build tools are enabled (${gameMode}). Survival tools are hidden; ` +
        "switch with /gamemode survival and call get_status to enable them.";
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
