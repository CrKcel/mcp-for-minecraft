#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ModClient } from "./core/modClient.js";
import { DisclosureController, registerStatusTool } from "./capabilities/index.js";

const eagerTools = /^(1|true|yes|on)$/i.test((process.env.MCP_MC_EAGER ?? "").trim());

const INSTRUCTIONS = eagerTools
  ? "Minecraft MCP server (all tools registered at startup). Call get_status to check readiness and game mode. " +
    "Call get_scripting_guide before writing complex run_build_script code."
  : "Minecraft MCP server. Call get_status first (and after changing worlds or game mode) to check readiness and " +
    "enable the tools for the current state. Call get_scripting_guide before writing complex run_build_script code.";

const mod = new ModClient();
const server = new McpServer(
  { name: "mcp-for-minecraft", version: "0.1.0" },
  { instructions: INSTRUCTIONS },
);

const disclosure = new DisclosureController(server, mod, eagerTools);
registerStatusTool(
  server,
  mod,
  (player) => disclosure.onStatusUnlocked(player),
  eagerTools,
  () => disclosure.resync(),
);
disclosure.startEager();
mod.onDisconnect(() => disclosure.onDisconnect());
mod.onReconnect(() => disclosure.onReconnect());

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
