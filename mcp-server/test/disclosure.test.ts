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

function modWithPlayer(player: () => PlayerState) {
  return {
    compatibilityError: null,
    info: null,
    error: null,
    reconnectInfo: { attempt: 0, inProgress: false, scheduled: false },
    protocol: 11,
    ensureConnected: async () => {},
    getPlayerState: async () => player(),
  } as unknown as ModClient;
}

test("controller registers nothing until the first get_status", () => {
  const { server, registered } = fakeServer();
  const controller = new DisclosureController(server, modWithPlayer(() => basePlayer));
  controller.onDisconnect();
  controller.onReconnect();
  assert.equal(registered.size, 0);
});

test("title screen unlocks the session toolkit; joining a world swaps the groups", () => {
  const { server, registered } = fakeServer();
  const controller = new DisclosureController(server, modWithPlayer(() => basePlayer));

  controller.onStatusUnlocked({ ...basePlayer, inWorld: false });
  const menuList = stateEnabled(registered);
  for (const name of ["list_worlds", "create_world", "open_world", "connect_server"]) {
    assert.ok(menuList.includes(name), `${name} must be enabled at the title screen`);
  }
  assert.ok(!menuList.includes("run_build_script"), "build toolkit stays hidden at the title screen");
  assert.ok(!menuList.includes("leave_world"), "leave_world is an in-world tool");
  assert.ok(!menuList.includes("get_survival_state"));

  controller.onStatusUnlocked({ ...basePlayer, gameMode: "creative" });
  const worldList = stateEnabled(registered);
  assert.ok(worldList.includes("run_build_script"));
  assert.ok(worldList.includes("leave_world"), "leave_world stays reachable in-world");
  for (const name of ["list_worlds", "create_world", "open_world", "connect_server"]) {
    assert.ok(!worldList.includes(name), `${name} must be hidden in-world`);
  }
});

test("reconnect at the title screen restores the session toolkit", async () => {
  const { server, registered } = fakeServer();
  const player: PlayerState = { ...basePlayer, inWorld: false };
  const mod = modWithPlayer(() => player);
  const controller = new DisclosureController(server, mod);

  controller.onStatusUnlocked(player);
  controller.onDisconnect();
  assert.deepEqual(
    stateEnabled(registered),
    [],
    "bridge loss hides the title-screen toolkit; build tools were never enabled without a world",
  );

  controller.onReconnect();
  await new Promise((resolve) => setTimeout(resolve, 10));
  const reconnected = stateEnabled(registered);
  assert.ok(reconnected.includes("list_worlds"), "reconnect at the title screen restores the session toolkit");
  assert.ok(!reconnected.includes("run_build_script"), "world tools stay hidden without a world");
});

test("survival play enables both toolkits; creative hides the survival toolkit", () => {
  const { server, registered } = fakeServer();
  const controller = new DisclosureController(server, modWithPlayer(() => basePlayer));

  controller.onStatusUnlocked({ ...basePlayer, gameMode: "survival" });
  const survivalList = stateEnabled(registered);
  assert.ok(survivalList.includes("run_build_script"));
  assert.ok(survivalList.includes("get_survival_state"));
  assert.ok(survivalList.includes("attack_entity"));
  assert.ok(survivalList.includes("craft_item"), "closed-loop crafting tools are disclosed in survival");
  assert.ok(survivalList.includes("trade_villager"));
  assert.ok(survivalList.includes("stop_actions"));

  controller.onStatusUnlocked({ ...basePlayer, gameMode: "creative" });
  const creativeList = stateEnabled(registered);
  assert.ok(creativeList.includes("run_build_script"), "build toolkit stays enabled in creative");
  assert.ok(creativeList.includes("stop_actions"), "emergency stop stays reachable after a mode switch");
  for (const name of ["get_survival_state", "scan_entities", "walk_to", "attack_entity", "dig_block", "craft_item", "trade_villager"]) {
    assert.ok(!creativeList.includes(name), `${name} must be hidden in creative`);
  }

  controller.onStatusUnlocked({ ...basePlayer, gameMode: "adventure" });
  assert.ok(stateEnabled(registered).includes("attack_entity"), "adventure keeps the survival toolkit");
});

test("flag-only fallback (older mod) still gates the toolkit", () => {
  const { server, registered } = fakeServer();
  const controller = new DisclosureController(server, modWithPlayer(() => basePlayer));
  controller.onStatusUnlocked({ ...basePlayer, creative: true, spectator: false });
  assert.ok(!stateEnabled(registered).includes("walk_to"));
  controller.onStatusUnlocked({ ...basePlayer, creative: false, spectator: false });
  assert.ok(stateEnabled(registered).includes("walk_to"));
});

test("disconnect disables everything; reconnect re-checks the game mode", async () => {
  const { server, registered } = fakeServer();
  let player: PlayerState = { ...basePlayer, gameMode: "survival" };
  const mod = modWithPlayer(() => player);
  const controller = new DisclosureController(server, mod);

  controller.onStatusUnlocked(player);
  controller.onDisconnect();
  const disconnected = stateEnabled(registered);
  assert.ok(disconnected.includes("run_build_script"), "build tools stay registered after a bridge drop");
  assert.ok(!disconnected.includes("get_survival_state"), "survival tools hide while the bridge is down");

  player = { ...basePlayer, gameMode: "creative" };
  controller.onReconnect();
  await new Promise((resolve) => setTimeout(resolve, 10));
  const reconnected = stateEnabled(registered);
  assert.ok(reconnected.includes("run_build_script"));
  assert.ok(!reconnected.includes("get_survival_state"), "reconnect re-checks the game mode");
});

test("eager mode registers the full fixed list and ignores disconnects", () => {
  const { server, registered } = fakeServer();
  const controller = new DisclosureController(server, modWithPlayer(() => basePlayer), true);
  controller.onDisconnect();
  controller.onReconnect();
  controller.startEager();
  const all = stateEnabled(registered);
  assert.ok(all.includes("run_build_script"));
  assert.ok(all.includes("get_survival_state"), "eager clients cannot handle list changes, so everything stays on");
  controller.onDisconnect();
  assert.equal(stateEnabled(registered).length, all.length);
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
  const mod = modWithPlayer(() => basePlayer);
  const controller = new DisclosureController(server, mod);
  registerStatusTool(server, mod, (player) => controller.onStatusUnlocked(player), false, () => controller.resync());

  // Tools must be registered before resync can notify.
  const first = (await handlers.get("get_status")!({})) as { content: Array<{ text: string }> };
  assert.equal(JSON.parse(first.content[0].text).toolListResynced, undefined);

  const result = (await handlers.get("get_status")!({ resync: true })) as { content: Array<{ text: string }> };
  const status = JSON.parse(result.content[0].text);
  assert.equal(status.toolListResynced, true);
  assert.equal(toolListChanges, 1);
  assert.ok(stateEnabled(registered).includes("run_build_script"));
});

test("get_status reports the game mode and a mode-filtered tool summary", async () => {
  const handlers = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const statusServer = {
    registerTool(name: string, _definition: unknown, handler: (args: never) => Promise<unknown>) {
      handlers.set(name, handler);
      return { name, enabled: true, enable() {}, disable() {} };
    },
  } as unknown as McpServer;
  const unlockedWith: PlayerState[] = [];
  const mod = modWithPlayer(() => ({ ...basePlayer, gameMode: "creative" }));
  registerStatusTool(
    statusServer,
    mod,
    (player) => unlockedWith.push(player),
    false,
  );

  const result = (await handlers.get("get_status")!({})) as { content: Array<{ text: string }> };
  const status = JSON.parse(result.content[0].text);
  assert.equal(status.gameMode, "creative");
  assert.equal(status.survivalToolkit, "hidden");
  const names = (status.tools as Array<{ name: string }>).map((tool) => tool.name);
  assert.ok(names.includes("run_build_script"));
  assert.ok(names.includes("stop_actions"));
  assert.ok(!names.includes("get_survival_state"));
  assert.match(status.hint, /\/gamemode survival/);
  assert.equal(unlockedWith.length, 1);
  assert.equal(unlockedWith[0].gameMode, "creative");
});

test("get_status keeps survival summaries for survival-family modes", async () => {
  const handlers = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const statusServer = {
    registerTool(name: string, _definition: unknown, handler: (args: never) => Promise<unknown>) {
      handlers.set(name, handler);
      return { name, enabled: true, enable() {}, disable() {} };
    },
  } as unknown as McpServer;
  const mod = modWithPlayer(() => ({ ...basePlayer, gameMode: "survival" }));
  registerStatusTool(statusServer, mod, () => {}, false);

  const result = (await handlers.get("get_status")!({})) as { content: Array<{ text: string }> };
  const status = JSON.parse(result.content[0].text);
  assert.equal(status.survivalToolkit, "enabled");
  const names = (status.tools as Array<{ name: string }>).map((tool) => tool.name);
  assert.ok(names.includes("get_survival_state"));
  assert.ok(names.includes("dig_block"));

  // flag-only fallback derives the mode for the report
  const legacyHandlers = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const legacyServer = {
    registerTool(name: string, _definition: unknown, handler: (args: never) => Promise<unknown>) {
      legacyHandlers.set(name, handler);
      return { name, enabled: true, enable() {}, disable() {} };
    },
  } as unknown as McpServer;
  const legacyMod = modWithPlayer(() => ({ ...basePlayer, creative: true }));
  registerStatusTool(legacyServer, legacyMod, () => {}, false);
  const legacyResult = (await legacyHandlers.get("get_status")!({})) as { content: Array<{ text: string }> };
  const legacyStatus = JSON.parse(legacyResult.content[0].text);
  assert.equal(legacyStatus.gameMode, "creative");
  assert.equal(legacyStatus.survivalToolkit, "hidden");
});

test("get_status at the title screen unlocks the session toolkit and lists its tools", async () => {
  const handlers = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const statusServer = {
    registerTool(name: string, _definition: unknown, handler: (args: never) => Promise<unknown>) {
      handlers.set(name, handler);
      return { name, enabled: true, enable() {}, disable() {} };
    },
  } as unknown as McpServer;
  const mod = modWithPlayer(() => ({ ...basePlayer, inWorld: false }));
  const unlockedWith: Array<PlayerState | null> = [];
  registerStatusTool(
    statusServer,
    mod,
    (player) => unlockedWith.push(player),
    false,
  );

  const result = (await handlers.get("get_status")!({})) as { content: Array<{ text: string }> };
  const status = JSON.parse(result.content[0].text);
  assert.equal(status.inWorld, false);
  assert.equal(status.menuToolkit, "enabled");
  const names = (status.tools as Array<{ name: string }>).map((tool) => tool.name);
  for (const name of ["list_worlds", "create_world", "open_world", "connect_server"]) {
    assert.ok(names.includes(name), `${name} must be summarized at the title screen`);
  }
  assert.ok(!names.includes("run_build_script"), "build tools stay unlisted at the title screen");
  assert.match(status.hint, /create_world/);
  assert.equal(unlockedWith.length, 1);
  assert.equal(unlockedWith[0], null, "the unlock callback receives null for the title-screen state");
});

test("describeWorldTools filters the survival toolkit and keeps stop_actions", () => {
  const mod = modWithPlayer(() => basePlayer);
  const buildOnly = describeWorldTools(mod, { survival: false }).map((tool) => tool.name);
  assert.ok(buildOnly.includes("run_build_script"));
  assert.ok(buildOnly.includes("stop_actions"));
  assert.ok(buildOnly.includes("leave_world"));
  assert.ok(!buildOnly.includes("walk_to"));
  const full = describeWorldTools(mod).map((tool) => tool.name);
  assert.ok(full.includes("walk_to"));
  const menu = describeWorldTools(mod, { menuOnly: true }).map((tool) => tool.name);
  assert.deepEqual(menu.sort(), ["connect_server", "create_world", "list_worlds", "open_world"]);
});
