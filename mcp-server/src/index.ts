#!/usr/bin/env node
import { McpServer, type RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ModClient } from "./modClient.js";
import { registerStatusTool, registerWorldTools } from "./tools.js";

const eagerTools = /^(1|true|yes|on)$/i.test((process.env.MCP_MC_EAGER ?? "").trim());

const mod = new ModClient();
const server = new McpServer(
  { name: "mcp-for-minecraft", version: "0.1.0" },
  {
    instructions: eagerTools
      ? "All tools are registered at startup. Ask the user to start Minecraft and load a world before building; " +
        "get_status reports whether the game is reachable. Inspect terrain with inspect_terrain (height/slope/surface " +
        "report plus flat-site search) and query_blocks; prepare sites with terraform (flatten/smooth/paint), then build " +
        "with run_build_script and an explicit anchor (singleplayer, or op level 2 on servers). Scripts can also " +
        "place signs, banners, containers, item frames, armor stands and other decorations; entities require singleplayer. " +
        "Where building is not permitted, or with litematic:true, structures are exported as Litematica (投影) .litematic " +
        "projection files the player can preview, paste or hand-build. " +
        "Query blocks with get_palette / find_blocks_by_color, check the world with get_player_state, run in-game commands " +
        "with run_command, verify with query_blocks (includeData for block entities) and query_entities, capture interiors " +
        "with capture_view views/inside, and use undo_last_job repeatedly to roll back up to 10 recent builds."
      : "Call get_status first. When Minecraft is running and a world is loaded, it unlocks the remaining tools " +
        "and returns their definitions. If it reports that the game is offline or no world is loaded, ask the user to " +
        "start the game and enter a world, then call get_status again. After that, inspect terrain with inspect_terrain " +
        "(height/slope/surface report plus flat-site search) and query_blocks; prepare sites with terraform " +
        "(flatten/smooth/paint), then build with run_build_script and an explicit anchor (singleplayer, or op level 2 on servers). " +
        "Scripts can also place signs, banners, containers, item frames, armor stands and other decorations; entities require " +
        "singleplayer. Where building is not permitted, or with litematic:true, structures are exported as Litematica (投影) " +
        ".litematic projection files the player can preview, paste or hand-build. Query blocks with get_palette / " +
        "find_blocks_by_color, check the world with get_player_state, run in-game commands with run_command, verify with " +
        "query_blocks (includeData for block entities) and query_entities, capture interiors with capture_view views/inside, " +
        "and use undo_last_job repeatedly to roll back up to 10 recent builds.",
  },
);

let worldTools: RegisteredTool[] | null = null;
let worldToolsUnlocked = false;

const setWorldToolsEnabled = (enabled: boolean): void => {
  if (!worldTools) {
    if (!enabled) {
      return;
    }
    worldTools = registerWorldTools(server, mod);
    return;
  }
  for (const tool of worldTools) {
    if (tool.enabled === enabled) {
      continue;
    }
    if (enabled) {
      tool.enable();
    } else {
      tool.disable();
    }
  }
};

registerStatusTool(server, mod, () => {
  worldToolsUnlocked = true;
  setWorldToolsEnabled(true);
}, eagerTools);

if (eagerTools) {
  setWorldToolsEnabled(true);
}
mod.onDisconnect(() => {
  if (!eagerTools) {
    setWorldToolsEnabled(false);
  }
});
mod.onReconnect(() => {
  if (!eagerTools && worldToolsUnlocked) {
    setWorldToolsEnabled(true);
  }
});

process.on("uncaughtException", (error) => {
  console.error("[mcp-for-minecraft] uncaught exception", error);
});
process.on("unhandledRejection", (reason) => {
  console.error("[mcp-for-minecraft] unhandled rejection", reason);
});
process.on("SIGINT", () => {
  mod.stop();
  process.exit(0);
});
process.on("SIGTERM", () => {
  mod.stop();
  process.exit(0);
});

const transport = new StdioServerTransport();
try {
  await server.connect(transport);
} catch (error) {
  console.error("[mcp-for-minecraft] failed to start MCP server", error);
  process.exit(1);
}
