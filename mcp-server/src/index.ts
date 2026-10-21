#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ModClient } from "./modClient.js";
import { registerTools } from "./tools.js";

const mod = new ModClient();
const server = new McpServer(
  { name: "mcp-for-minecraft", version: "0.1.0" },
  {
    instructions:
      "Build structures in Minecraft creative mode by writing JavaScript with run_build_script. " +
      "Query blocks with get_palette / find_blocks_by_color, check the world with get_player_state, " +
      "and verify results with capture_view (freecam screenshots that do not move the player).",
  },
);
registerTools(server, mod);

const transport = new StdioServerTransport();
await server.connect(transport);

process.on("SIGINT", () => {
  process.exit(0);
});
