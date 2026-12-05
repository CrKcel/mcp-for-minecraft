#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ModClient } from "./core/modClient.js";
import { DisclosureController, registerStatusTool } from "./capabilities/index.js";

const eagerTools = /^(1|true|yes|on)$/i.test((process.env.MCP_MC_EAGER ?? "").trim());

/** How get_status reports state and discloses tools; the only part that differs between the two modes. */
const GET_STATUS_HINT = eagerTools
  ? "All tools are registered at startup, so get_status only reports whether Minecraft is reachable and the " +
    "current game mode. Ask the user to start Minecraft and load a world before building. If the game is " +
    "offline, ask the user to start it, then call get_status again. "
  : "Call get_status first and again whenever the game state changes: it re-checks state on every call. In a " +
    "world it unlocks the building tools and returns a one-line summary of each; at the title screen it unlocks " +
    "the world-session tools so you can enter a world yourself. The survival toolkit is disclosed only in " +
    "survival/adventure mode, while creative/spectator play gets the building toolkit. If the game is offline, " +
    "ask the user to start it, then call get_status again. ";

/** Shared workflow hint appended to the server instructions in both modes. */
const WORKFLOW_HINT =
  "At the title screen use the world-session tools: list_worlds (existing saves), " +
  "create_world (new world with normal/flat/large_biomes/amplified type, seed, game mode), open_world and " +
  "connect_server join it — leave_world saves and returns to the title screen for switching. " +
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
  "For survival play there is a separate toolkit (stop_actions always stays available): get_survival_state " +
  "(health/hunger/effects), scan_entities (mob radar with uuids), manage_inventory (read and rearrange slots), " +
  "walk_to/follow_entity (movement, optional Baritone A* when that mod is installed), attack_entity (approach + " +
  "charged melee swings), use_item (eat/drink/bow), interact_block (doors/chests), place_block (bridging/towers), " +
  "dig_block (survival-timed mining) and stop_actions (emergency stop). One sustained action runs at a time; " +
  "everything obeys survival rules. " +
  "Reactive play: read_chat reads recent chat (cursor-based, includeSystem optionally) and send_chat talks " +
  "publicly or whispers a target; read_events incrementally reads game events (chat, vitals, hurt/death, player " +
  "presence, entity proximity, watched block regions) by passing nextCursor as `since`; subscribe_events " +
  "reconfigures what is collected (entity proximity and block regions are opt-in). watch_for is a one-shot wait " +
  "that returns when a condition matches — use it for “alert when hurt, then flee”, “reply when someone talks”, " +
  "“warn when a hostile mob approaches” or “know when a player joins”; it waits for future events by default " +
  "(pass `since` to replay buffered history) and timing out is a normal result, so loop with short timeouts " +
  "instead of very long waits.";

const mod = new ModClient();
const server = new McpServer(
  { name: "mcp-for-minecraft", version: "0.1.0" },
  { instructions: GET_STATUS_HINT + WORKFLOW_HINT },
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
