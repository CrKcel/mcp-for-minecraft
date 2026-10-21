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
        "get_status reports whether the game is reachable. Build structures in creative mode by writing " +
        "JavaScript with run_build_script, query blocks with get_palette / find_blocks_by_color, " +
        "check the world with get_player_state, and verify results with capture_view."
      : "Call get_status first. When Minecraft is running and a world is loaded, it unlocks the remaining tools " +
        "and returns their definitions. If it reports that the game is offline or no world is loaded, ask the user to " +
        "start the game and enter a world, then call get_status again. After that, build structures in creative mode " +
        "by writing JavaScript with run_build_script, query blocks with get_palette / find_blocks_by_color, " +
        "check the world with get_player_state, and verify results with capture_view.",
  },
);

let worldTools: RegisteredTool[] | null = null;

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

registerStatusTool(server, mod, () => setWorldToolsEnabled(true), eagerTools);

if (eagerTools) {
  setWorldToolsEnabled(true);
}
mod.onDisconnect(() => {
  if (!eagerTools) {
    setWorldToolsEnabled(false);
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);

process.on("SIGINT", () => {
  process.exit(0);
});
