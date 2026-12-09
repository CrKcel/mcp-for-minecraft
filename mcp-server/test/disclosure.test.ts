import test from "node:test";
import assert from "node:assert/strict";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ModClient } from "../src/core/modClient.js";
import type { PlayerState } from "../src/core/protocol.js";
import { DisclosureController } from "../src/capabilities/disclosure.js";
import { describeWorldTools, registerStatusTool } from "../src/capabilities/index.js";

process.env.MCP_MC_SANDBOX_INLINE = "1";

interface FakeHandle {
  name: string;
  enabled: boolean;
  enable(): void;
  disable(): void;
}

function fakeServer() {
  const registered = new Map<string, FakeHandle>();
  let toolListChanges = 0;
  const server = {
    registerTool(name: string): FakeHandle {
      const handle: FakeHandle = {
        name,
        enabled: true,
        enable() {
          handle.enabled = true;
        },
        disable() {
          handle.enabled = false;
        },
      };
      registered.set(name, handle);
      return handle;
    },
    sendToolListChanged() {
      toolListChanges++;
    },
  };
  return {
    server: server as unknown as McpServer,
    registered,
    toolListChanges: () => toolListChanges,
  };
}

const basePlayer: PlayerState = {
  inWorld: true,
  singleplayer: true,
  strategy: "direct",
  opLevel: 2,
};

function stateEnabled(registered: Map<string, FakeHandle>) {
  return [...registered.values()].filter((tool) => tool.enabled).map((tool) => tool.name).sort();
}

/** Player-state subset pushed by the mod. */
interface PushedState {
  inWorld: boolean;
  gameMode?: string;
  creative?: boolean;
  spectator?: boolean;
}

/** Mod stub for the controller: records the push listener and connection attempts. */
function pushMod(options: { connect?: "ok" | "fail" | "hang" } = {}) {
  const listeners = new Set<(state: PushedState) => void>();
  let connects = 0;
  const mod = {
    compatibilityError: null,
    info: null,
    error: null,
    reconnectInfo: { attempt: 0, inProgress: false, scheduled: false },
    protocol: 17,
    ensureConnected:
      options.connect === "fail"
        ? async () => {
            connects++;
            throw new Error("game is not running");
          }
        : options.connect === "hang"
          ? () => {
              connects++;
              return new Promise<void>(() => {});
            }
          : async () => {
              connects++;
            },
    getPlayerState: async () => basePlayer,
    onPlayerStateChanged: (listener: (state: PushedState) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  } as unknown as ModClient;
  return {
    mod,
    connects: () => connects,
    emit(state: PushedState) {
      for (const listener of [...listeners]) {
        listener(state);
      }
    },
  };
}

/** Mod stub for the status tool: answers playerState directly. */
function modWithPlayer(player: () => PlayerState) {
  return {
    compatibilityError: null,
    info: null,
    error: null,
    reconnectInfo: { attempt: 0, inProgress: false, scheduled: false },
    protocol: 17,
    ensureConnected: async () => {},
    getPlayerState: async () => player(),
    onPlayerStateChanged: () => () => {},
  } as unknown as ModClient;
}

test("start registers the full set and exposes the shared in-world tools until a state push arrives", () => {
  const { server, registered } = fakeServer();
  const { mod, connects } = pushMod({ connect: "hang" });
  const controller = new DisclosureController(server, mod);

  controller.start();

  const enabled = stateEnabled(registered);
  assert.ok(registered.size > 20, "all world tools are registered at startup");
  assert.ok(enabled.includes("query_blocks"), "shared in-world tools are the unknown-state default");
  assert.ok(enabled.includes("stop_actions"));
  assert.ok(!enabled.includes("manage_session"), "menu tools wait for the title-screen push");
  assert.ok(!enabled.includes("run_build_script"), "creative tools wait for a game-mode push");
  assert.ok(!enabled.includes("move"), "survival tools wait for a game-mode push");
  assert.equal(connects(), 1, "start makes a single connection attempt and never polls");
});

test("the handshake push enables the session toolkit at the title screen", () => {
  const { server, registered } = fakeServer();
  const { mod, emit } = pushMod();
  const controller = new DisclosureController(server, mod);

  controller.start();
  emit({ inWorld: false });

  const enabled = stateEnabled(registered);
  assert.ok(enabled.includes("manage_session"), "manage_session is enabled by the push, not get_status");
  assert.ok(!enabled.includes("run_build_script"), "build toolkit stays hidden at the title screen");
  assert.ok(!enabled.includes("leave_world"), "leave_world is an in-world tool");
  assert.ok(!enabled.includes("move"));
});

test("pushed game-mode changes swap creative and survival toolkits", () => {
  const { server, registered } = fakeServer();
  const { mod, emit } = pushMod();
  const controller = new DisclosureController(server, mod);

  controller.start();
  emit({ inWorld: true, gameMode: "survival" });
  const survivalList = stateEnabled(registered);
  assert.ok(survivalList.includes("query_blocks"), "shared world tools are enabled in survival");
  assert.ok(survivalList.includes("move"));
  assert.ok(survivalList.includes("attack_entity"));
  assert.ok(survivalList.includes("craft"), "closed-loop crafting tools are disclosed in survival");
  assert.ok(survivalList.includes("trade_villager"));
  assert.ok(survivalList.includes("stop_actions"));
  for (const name of [
    "run_build_script",
    "edit_terrain",
    "get_scripting_guide",
    "manage_jobs",
    "palette",
  ]) {
    assert.ok(!survivalList.includes(name), `${name} must be hidden in survival`);
  }

  emit({ inWorld: true, gameMode: "creative" });
  const creativeList = stateEnabled(registered);
  assert.ok(creativeList.includes("run_build_script"), "creative build tools switch in on the push");
  assert.ok(creativeList.includes("edit_terrain"));
  assert.ok(creativeList.includes("palette"));
  assert.ok(creativeList.includes("manage_jobs"));
  assert.ok(creativeList.includes("stop_actions"), "emergency stop stays reachable after a mode switch");
  for (const name of ["manage_inventory", "move", "attack_entity", "block_action", "craft", "trade_villager"]) {
    assert.ok(!creativeList.includes(name), `${name} must be hidden in creative`);
  }

  emit({ inWorld: true, gameMode: "adventure" });
  const adventureList = stateEnabled(registered);
  assert.ok(adventureList.includes("attack_entity"), "adventure keeps the survival toolkit");
  assert.ok(!adventureList.includes("run_build_script"), "adventure hides creative build tools");

  emit({ inWorld: true, gameMode: "spectator" });
  const spectatorList = stateEnabled(registered);
  assert.ok(spectatorList.includes("query_blocks"), "shared world tools stay enabled in spectator");
  assert.ok(spectatorList.includes("capture_view"), "freecam capture stays enabled in spectator");
  assert.ok(spectatorList.includes("stop_actions"), "emergency stop stays enabled in spectator");
  for (const name of [
    "run_build_script",
    "edit_terrain",
    "get_scripting_guide",
    "manage_jobs",
    "palette",
  ]) {
    assert.ok(!spectatorList.includes(name), `${name} must be hidden in spectator`);
  }
  for (const name of ["manage_inventory", "move", "attack_entity", "block_action", "craft", "trade_villager"]) {
    assert.ok(!spectatorList.includes(name), `${name} must be hidden in spectator`);
  }

  emit({ inWorld: false });
  const menuList = stateEnabled(registered);
  assert.ok(menuList.includes("manage_session"), "leaving the world swaps the session toolkit back in");
  assert.ok(!menuList.includes("attack_entity"));
});

test("flag-only fallback (older mod) still gates the toolkit", () => {
  const { server, registered } = fakeServer();
  const { mod, emit } = pushMod();
  const controller = new DisclosureController(server, mod);

  controller.start();
  emit({ inWorld: true, creative: true, spectator: false });
  assert.ok(stateEnabled(registered).includes("run_build_script"));
  assert.ok(!stateEnabled(registered).includes("move"));

  emit({ inWorld: true, creative: false, spectator: true });
  assert.ok(stateEnabled(registered).includes("query_blocks"));
  assert.ok(!stateEnabled(registered).includes("run_build_script"));
  assert.ok(!stateEnabled(registered).includes("move"));

  emit({ inWorld: true, creative: false, spectator: false });
  assert.ok(!stateEnabled(registered).includes("run_build_script"));
  assert.ok(stateEnabled(registered).includes("move"));
});

test("eager mode enables the full fixed list and never connects", () => {
  const { server, registered } = fakeServer();
  const { mod, connects } = pushMod();
  const controller = new DisclosureController(server, mod, true);

  controller.start();

  const all = stateEnabled(registered);
  assert.ok(all.includes("run_build_script"));
  assert.ok(all.includes("move"));
  assert.ok(all.includes("manage_session"), "eager clients cannot handle list changes, so everything stays on");
  assert.equal(connects(), 0, "eager mode does not touch the bridge");
});

test("get_status resync re-sends the tool-list change notification", async () => {
  const registered = new Map<string, FakeHandle>();
  const handlers = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  let toolListChanges = 0;
  const server = {
    registerTool(name: string, _definition: unknown, handler: (args: never) => Promise<unknown>) {
      handlers.set(name, handler as (args: Record<string, unknown>) => Promise<unknown>);
      const handle: FakeHandle = {
        name,
        enabled: true,
        enable() {
          handle.enabled = true;
        },
        disable() {
          handle.enabled = false;
        },
      };
      registered.set(name, handle);
      return handle;
    },
    sendToolListChanged() {
      toolListChanges++;
    },
  } as unknown as McpServer;
  const { mod, emit } = pushMod();
  const controller = new DisclosureController(server, mod);
  registerStatusTool(server, mod, false, () => controller.resync());
  controller.start();
  emit({ inWorld: true, gameMode: "creative" });
  assert.ok(stateEnabled(registered).includes("run_build_script"));

  const result = (await handlers.get("get_status")!({ resync: true })) as { content: Array<{ text: string }> };
  const status = JSON.parse(result.content[0].text);
  assert.equal(status.toolListResynced, true);
  assert.equal(toolListChanges, 1);
  assert.ok(stateEnabled(registered).includes("run_build_script"), "get_status does not change the toolkit");
});

test("get_status reports the game mode without unlocking anything", async () => {
  const handlers = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const statusServer = {
    registerTool(name: string, _definition: unknown, handler: (args: never) => Promise<unknown>) {
      handlers.set(name, handler);
      return { name, enabled: true, enable() {}, disable() {} };
    },
  } as unknown as McpServer;
  const mod = modWithPlayer(() => ({ ...basePlayer, gameMode: "creative" }));
  registerStatusTool(statusServer, mod, false);

  const result = (await handlers.get("get_status")!({})) as { content: Array<{ text: string }> };
  const status = JSON.parse(result.content[0].text);
  assert.equal(status.gameMode, "creative");
  assert.equal(status.toolMode, "progressive");
  assert.equal(status.creativeToolkit, "enabled");
  assert.equal(status.survivalToolkit, "hidden");
  assert.equal(status.tools, undefined, "get_status should not duplicate tools/list into tool output");
  assert.match(status.hint, /automatically/);
});

test("get_status reports the survival toolkit for survival-family modes", async () => {
  const handlers = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const statusServer = {
    registerTool(name: string, _definition: unknown, handler: (args: never) => Promise<unknown>) {
      handlers.set(name, handler);
      return { name, enabled: true, enable() {}, disable() {} };
    },
  } as unknown as McpServer;
  const mod = modWithPlayer(() => ({ ...basePlayer, gameMode: "survival" }));
  registerStatusTool(statusServer, mod, false);

  const result = (await handlers.get("get_status")!({})) as { content: Array<{ text: string }> };
  const status = JSON.parse(result.content[0].text);
  assert.equal(status.creativeToolkit, "hidden");
  assert.equal(status.survivalToolkit, "enabled");
  assert.equal(status.tools, undefined);

  // flag-only fallback derives the mode for the report
  const legacyHandlers = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const legacyServer = {
    registerTool(name: string, _definition: unknown, handler: (args: never) => Promise<unknown>) {
      legacyHandlers.set(name, handler);
      return { name, enabled: true, enable() {}, disable() {} };
    },
  } as unknown as McpServer;
  const legacyMod = modWithPlayer(() => ({ ...basePlayer, creative: true }));
  registerStatusTool(legacyServer, legacyMod, false);
  const legacyResult = (await legacyHandlers.get("get_status")!({})) as { content: Array<{ text: string }> };
  const legacyStatus = JSON.parse(legacyResult.content[0].text);
  assert.equal(legacyStatus.gameMode, "creative");
  assert.equal(legacyStatus.creativeToolkit, "enabled");
  assert.equal(legacyStatus.survivalToolkit, "hidden");
});

test("get_status in spectator mode reports both creative and survival toolkits hidden", async () => {
  const handlers = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const statusServer = {
    registerTool(name: string, _definition: unknown, handler: (args: never) => Promise<unknown>) {
      handlers.set(name, handler);
      return { name, enabled: true, enable() {}, disable() {} };
    },
  } as unknown as McpServer;
  const mod = modWithPlayer(() => ({ ...basePlayer, gameMode: "spectator", spectator: true }));
  registerStatusTool(statusServer, mod, false);

  const result = (await handlers.get("get_status")!({})) as { content: Array<{ text: string }> };
  const status = JSON.parse(result.content[0].text);
  assert.equal(status.gameMode, "spectator");
  assert.equal(status.creativeToolkit, "hidden");
  assert.equal(status.survivalToolkit, "hidden");
  assert.match(status.hint, /spectator/);
});

test("get_status at the title screen reports the session toolkit", async () => {
  const handlers = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const statusServer = {
    registerTool(name: string, _definition: unknown, handler: (args: never) => Promise<unknown>) {
      handlers.set(name, handler);
      return { name, enabled: true, enable() {}, disable() {} };
    },
  } as unknown as McpServer;
  const mod = modWithPlayer(() => ({ ...basePlayer, inWorld: false }));
  registerStatusTool(statusServer, mod, false);

  const result = (await handlers.get("get_status")!({})) as { content: Array<{ text: string }> };
  const status = JSON.parse(result.content[0].text);
  assert.equal(status.inWorld, false);
  assert.equal(status.menuToolkit, "enabled");
  assert.equal(status.tools, undefined);
  assert.match(status.hint, /manage_session/);
});

test("describeWorldTools filters creative and survival toolkits and keeps stop_actions", () => {
  const mod = modWithPlayer(() => basePlayer);
  const creativeOnly = describeWorldTools(mod, { survival: false }).map((tool) => tool.name);
  assert.ok(creativeOnly.includes("run_build_script"));
  assert.ok(creativeOnly.includes("stop_actions"));
  assert.ok(creativeOnly.includes("leave_world"));
  assert.ok(!creativeOnly.includes("move"));
  const survivalOnly = describeWorldTools(mod, { creative: false }).map((tool) => tool.name);
  assert.ok(survivalOnly.includes("move"));
  assert.ok(survivalOnly.includes("query_blocks"));
  assert.ok(survivalOnly.includes("stop_actions"));
  assert.ok(!survivalOnly.includes("run_build_script"));
  assert.ok(!survivalOnly.includes("edit_terrain"));
  const full = describeWorldTools(mod).map((tool) => tool.name);
  assert.ok(full.includes("move"));
  assert.ok(full.includes("run_build_script"));
  const menu = describeWorldTools(mod, { menuOnly: true }).map((tool) => tool.name);
  assert.deepEqual(menu.sort(), ["manage_session"]);
});
