#!/usr/bin/env node
import { McpServer, type RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ModClient } from "./modClient.js";
import { registerStatusTool, registerWorldTools } from "./tools.js";

const eagerTools = /^(1|true|yes|on)$/i.test((process.env.MCP_MC_EAGER ?? "").trim());

/** Shared workflow hint appended to the server instructions in both modes. */
const WORKFLOW_HINT =
  "Inspect terrain with inspect_terrain (height/slope/surface report plus flat-site search) and query_blocks; " +
  "prepare sites with edit_terrain (flatten/smooth/paint), then build with run_build_script and an explicit anchor " +
  "(singleplayer, or op level 2 on servers); get_scripting_guide returns the full script DSL reference. Scripts can " +
  "also place signs, banners, containers, item frames, armor stands and other decorations; entities require " +
  "singleplayer. run_build_script and edit_terrain take a mode: place (default), dryRun, preview (isometric PNG) or " +
  "export; where building is not permitted, or with mode \"export\", structures are exported as Litematica (投影) " +
  ".litematic projection files the player can preview, paste or hand-build. Pick blocks with get_palette (optional " +
  "hex for nearest-colour search), check the world with get_player_state, run in-game commands with run_command, " +
  "verify with query_blocks (includeData for block entities) and query_entities, capture interiors with " +
  "capture_view views/inside, and use undo_last_job repeatedly to roll back up to 10 recent builds. " +
  "For survival play there is a separate toolkit: get_survival_state (health/hunger/effects), scan_entities (mob " +
  "radar with uuids), manage_inventory (read and rearrange slots), walk_to/follow_entity (movement, optional " +
  "Baritone A* when that mod is installed), attack_entity (approach + charged melee swings), use_item (eat/drink/" +
  "bow), interact_block (doors/chests), place_block (bridging/towers), dig_block (survival-timed mining) and " +
  "stop_actions (emergency stop). One sustained action runs at a time; everything obeys survival rules.";

const mod = new ModClient();
const server = new McpServer(
  { name: "mcp-for-minecraft", version: "0.1.0" },
  {
    instructions: eagerTools
      ? "All tools are registered at startup. Ask the user to start Minecraft and load a world before building; " +
        "get_status reports whether the game is reachable. " +
        WORKFLOW_HINT
      : "Call get_status first. When Minecraft is running and a world is loaded, it unlocks the remaining tools " +
        "and returns a one-line summary of each. If it reports that the game is offline or no world is loaded, ask " +
        "the user to start the game and enter a world, then call get_status again. " +
        WORKFLOW_HINT,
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
