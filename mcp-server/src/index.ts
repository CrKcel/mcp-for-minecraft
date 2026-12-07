#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ModClient } from "./core/modClient.js";
import { DisclosureController, registerStatusTool } from "./capabilities/index.js";

const eagerTools = /^(1|true|yes|on)$/i.test((process.env.MCP_MC_EAGER ?? "").trim());

const CREATIVE_DECOUPLING_RULE =
  "In creative mode, build coordinates are decoupled from the player: always pass explicit world coordinates/anchor, " +
  "never move or teleport the player unless the user explicitly asks, and remind the player not to move far away " +
  "during construction so target chunks stay loaded.";

const INSTRUCTIONS = eagerTools
  ? "Minecraft MCP server (all tools registered at startup). Call get_status to check readiness and game mode. " +
    "Call get_scripting_guide before writing complex run_build_script code. " +
    CREATIVE_DECOUPLING_RULE
  : "Minecraft MCP server. Tools are enabled automatically for the current game mode and world; " +
    "call get_status to diagnose connection or world state. " +
    "Call get_scripting_guide before writing complex run_build_script code. " +
    CREATIVE_DECOUPLING_RULE;

const mod = new ModClient();
const server = new McpServer(
  { name: "mcp-for-minecraft", version: "0.1.0" },
  { instructions: INSTRUCTIONS },
);

const disclosure = new DisclosureController(server, mod, eagerTools);
registerStatusTool(server, mod, eagerTools, () => disclosure.resync());
disclosure.start();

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
