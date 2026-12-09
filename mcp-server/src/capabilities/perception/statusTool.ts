import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ModClient } from "../../core/modClient.js";
import { creativeToolkitActive } from "../disclosure.js";
import { survivalToolkitActive } from "../survival/survivalTools.js";
import { textResult } from "../../shared/toolResults.js";

const OFFLINE_HINT =
  "Minecraft is not reachable. Start the game with the mcp-for-minecraft mod; the tool sets switch on " +
  "automatically once the bridge connects.";

/**
 * Informational status tool. Tool sets are disclosed automatically from the live
 * game state (see DisclosureController); get_status only reports what is
 * connected and which toolkit is active, plus an optional tool-list resync for
 * clients that missed a list_changed notification.
 */
export function registerStatusTool(
  server: McpServer,
  mod: ModClient,
  eagerTools = false,
  resyncTools: () => boolean = () => false,
): void {
  server.registerTool(
"get_status",
{
  title: "Get bridge status",
  description: eagerTools
    ? "Check Minecraft connection, world state, and game mode."
    : "Check Minecraft connection, world state, and game mode; tool sets follow the game mode automatically.",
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
      status.menuToolkit = "enabled";
      status.creativeToolkit = eagerTools ? "enabled" : "hidden";
      status.survivalToolkit = eagerTools ? "enabled" : "hidden";
      status.hint = eagerTools
        ? "All tools are enabled."
        : "At title screen. manage_session is enabled; in-world tools switch in automatically after joining a world.";
      if (args.resync) {
        status.toolListResynced = resyncTools();
      }
      return textResult(status);
    }
    status.menuToolkit = eagerTools ? "enabled" : "hidden";
    const gameMode = player.gameMode
      ?? (player.creative ? "creative" : player.spectator ? "spectator" : "survival");
    const creativeActive = creativeToolkitActive(player);
    const survivalActive = survivalToolkitActive(player);
    status.gameMode = gameMode;
    status.creativeToolkit = eagerTools || creativeActive ? "enabled" : "hidden";
    status.survivalToolkit = eagerTools || survivalActive ? "enabled" : "hidden";
    const warnings: string[] = [];
    if (!player.singleplayer && (player.opLevel ?? 0) < 2) {
      warnings.push(
        "Building on a server requires op level 2; run_build_script/edit_terrain will instead export a " +
          "Litematica (投影) .litematic projection file the player can preview or hand-build.",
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
        `World and survival tools are active (game mode: ${gameMode}); the toolkit follows game-mode ` +
        "changes automatically.";
    } else if (creativeActive) {
      status.hint =
        `World and creative build tools are active (${gameMode}); the toolkit follows game-mode ` +
        "changes automatically. Build coordinates are decoupled from the player: pass explicit world coordinates/anchor " +
        "and do not teleport the player unless asked.";
    } else {
      status.hint =
        `World tools are active (game mode: ${gameMode}); creative build and survival tools are hidden in ` +
        "spectator mode, and the toolkit follows game-mode changes automatically.";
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
