import test from "node:test";
import assert from "node:assert/strict";
import type { ModClient } from "../src/core/modClient.js";
import { survivalToolkitActive, survivalToolDefinitions } from "../src/capabilities/survival/survivalTools.js";

interface Recorded {
  payload: Record<string, unknown>;
  timeoutMs: number;
}

function stubMod(reply: (payload: Record<string, unknown>) => unknown = () => ({ op: "ok", status: "ok", ok: true })) {
  const calls: Recorded[] = [];
  const mod = {
    compatibilityError: null as string | null,
    async ensureConnected() {},
    async survival(payload: Record<string, unknown>, timeoutMs = 30000) {
      calls.push({ payload, timeoutMs });
      return reply(payload);
    },
  };
  return { mod: mod as unknown as ModClient, calls };
}

function toolNamed(mod: ModClient, name: string) {
  const tool = survivalToolDefinitions(mod).find((entry) => entry.name === name);
  assert.ok(tool, `tool ${name} must be registered`);
  return tool;
}

test("survival toolkit registers the full closed-loop toolset with summaries", () => {
  const { mod } = stubMod();
  const definitions = survivalToolDefinitions(mod);
  const names = definitions.map((tool) => tool.name);
  assert.deepEqual(names, [
    "get_survival_state",
    "scan_entities",
    "manage_inventory",
    "manage_equipment",
    "query_recipe",
    "craft_item",
    "manage_container",
    "transfer_items",
    "use_anvil",
    "enchant_item",
    "use_grindstone",
    "trade_villager",
    "look_at",
    "walk_to",
    "follow_entity",
    "attack_entity",
    "use_item",
    "interact_block",
    "place_block",
    "dig_block",
    "stop_actions",
  ]);
  for (const tool of definitions) {
    assert.ok(tool.title && tool.summary && tool.description.length > 40, `${tool.name} needs docs`);
  }
});

test("survival tools are audience survival; only stop_actions is always available", () => {
  const { mod } = stubMod();
  const definitions = survivalToolDefinitions(mod);
  const always = definitions.filter((tool) => (tool.audience ?? "always") === "always");
  assert.deepEqual(
    always.map((tool) => tool.name),
    ["stop_actions"],
    "stop_actions must stay disclosed in every game mode so running actions can be cancelled",
  );
  for (const tool of definitions) {
    if (tool.name !== "stop_actions") {
      assert.equal(tool.audience, "survival", `${tool.name} should be survival-only`);
    }
  }
});

test("survivalToolkitActive follows the reported game mode with flag fallback", () => {
  assert.equal(survivalToolkitActive({ gameMode: "survival" }), true);
  assert.equal(survivalToolkitActive({ gameMode: "adventure" }), true);
  assert.equal(survivalToolkitActive({ gameMode: "creative" }), false);
  assert.equal(survivalToolkitActive({ gameMode: "spectator" }), false);
  // older mods report only creative/spectator flags; survival and adventure both keep the toolkit
  assert.equal(survivalToolkitActive({ creative: false, spectator: false }), true);
  assert.equal(survivalToolkitActive({ creative: true }), false);
  assert.equal(survivalToolkitActive({ spectator: true }), false);
});

test("manage_inventory without action queries the inventory", async () => {
  const { mod, calls } = stubMod(() => ({ inventory: { selected: 0, hotbar: [], main: [] } }));
  const result = await toolNamed(mod, "manage_inventory").handler({});
  assert.equal(result.isError, undefined);
  assert.equal(calls[0].payload.op, "inventory");
  assert.match(result.content[0].text, /"selected": 0/);
});

test("manage_inventory forwards slot actions and validates required slot", async () => {
  const { mod, calls } = stubMod();
  const ok = await toolNamed(mod, "manage_inventory").handler({ action: "swap", slot: { container: "main", index: 3 }, to: 2 });
  assert.equal(ok.isError, undefined);
  assert.deepEqual(calls[0].payload, {
    op: "inventoryAction",
    action: "swap",
    slot: { container: "main", index: 3 },
    to: 2,
  });

  const missing = await toolNamed(mod, "manage_inventory").handler({ action: "move" });
  assert.equal(missing.isError, true);
  assert.match(missing.content[0].text, /'slot' is required/);
  assert.equal(calls.length, 1, "invalid input must not reach the mod");
});

test("manage_inventory dropAll needs no slot but requires the item", async () => {
  const { mod, calls } = stubMod();
  const result = await toolNamed(mod, "manage_inventory").handler({
    action: "dropAll",
    item: "minecraft:cobblestone",
  });
  assert.equal(result.isError, undefined);
  assert.deepEqual(calls[0].payload, {
    op: "inventoryAction",
    action: "dropAll",
    item: "minecraft:cobblestone",
  });
});

test("walk_to passes engine options and scales the request timeout with the tick budget", async () => {
  const { mod, calls } = stubMod();
  const result = await toolNamed(mod, "walk_to").handler({
    target: [100, 64, -20],
    engine: "baritone",
    timeoutTicks: 1200,
  });
  assert.equal(result.isError, undefined);
  assert.equal(calls[0].timeoutMs, 1200 * 50 + 10000);
  assert.equal(calls[0].payload.op, "walk");
  assert.deepEqual(calls[0].payload.target, [100, 64, -20]);
});

test("use_item maps hand and ticks onto the mod payload", async () => {
  const { mod, calls } = stubMod();
  await toolNamed(mod, "use_item").handler({ ticks: 40, hand: "offhand" });
  assert.deepEqual(calls[0].payload, { op: "useItem", ticks: 40, hand: "offhand" });
});

test("entity tools forward uuid or type filters verbatim", async () => {
  const { mod, calls } = stubMod();
  await toolNamed(mod, "attack_entity").handler({ entity: "abc-123", swings: 12, crit: false });
  await toolNamed(mod, "follow_entity").handler({ type: "cow", durationTicks: 100 });
  assert.deepEqual(calls[0].payload, {
    op: "attack",
    entity: "abc-123",
    swings: 12,
    crit: false,
  });
  assert.deepEqual(calls[1].payload, { op: "follow", type: "cow", durationTicks: 100 });
});

test("dig_block forwards autoTool and the tick budget", async () => {
  const { mod, calls } = stubMod();
  await toolNamed(mod, "dig_block").handler({
    pos: [1, 62, 3],
    autoTool: true,
    timeoutTicks: 200,
  });
  assert.equal(calls[0].timeoutMs, 200 * 50 + 10000);
  assert.deepEqual(calls[0].payload, {
    op: "dig",
    pos: [1, 62, 3],
    autoTool: true,
    timeoutTicks: 200,
  });
});

test("protocol errors surface as tool errors, not crashes", async () => {
  const failing = {
    compatibilityError: null,
    async ensureConnected() {},
    async survival() {
      throw new Error("request 'survival' timed out");
    },
  };
  const result = await toolNamed(failing as unknown as ModClient, "get_survival_state").handler({});
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /timed out/);
});
