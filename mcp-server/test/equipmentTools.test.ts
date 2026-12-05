import test from "node:test";
import assert from "node:assert/strict";
import { survivalToolDefinitions } from "../src/capabilities/survival/survivalTools.js";
import { stubMod, toolNamed } from "./survivalStub.js";

const definitions = (mod: ReturnType<typeof stubMod>["mod"]) => survivalToolDefinitions(mod);

test("manage_inventory equipment uses the instant equipmentState op", async () => {
  const { mod, calls } = stubMod(() => ({ op: "equipmentState", status: "state", state: {} }));
  const result = await toolNamed(definitions(mod), "manage_inventory").handler({ action: "equipment" });
  assert.equal(result.isError, undefined);
  assert.equal(calls[0].timeoutMs, 15000);
  assert.deepEqual(calls[0].payload, { op: "equipmentState" });
});

test("manage_inventory best requires a mode and a tool target", async () => {
  const { mod, calls } = stubMod();
  const missingMode = await toolNamed(definitions(mod), "manage_inventory").handler({ action: "best" });
  assert.equal(missingMode.isError, true);
  assert.match(missingMode.content[0].text, /mode/);
  const missingTarget = await toolNamed(definitions(mod), "manage_inventory").handler({
    action: "best",
    mode: "tool",
  });
  assert.equal(missingTarget.isError, true);
  assert.match(missingTarget.content[0].text, /targetBlock.*targetPos/);
  assert.equal(calls.length, 0);
});

test("manage_inventory equip forwards item and slot", async () => {
  const { mod, calls } = stubMod();
  await toolNamed(definitions(mod), "manage_inventory").handler({
    action: "equip",
    item: "minecraft:iron_helmet",
    slot: "head",
  });
  assert.deepEqual(calls[0].payload, {
    op: "equipmentAction",
    action: "equip",
    item: "minecraft:iron_helmet",
    slot: "head",
  });
});

test("manage_inventory best tool forwards the target and timeout", async () => {
  const { mod, calls } = stubMod();
  await toolNamed(definitions(mod), "manage_inventory").handler({
    action: "best",
    mode: "tool",
    targetPos: [4, 60, 4],
    dryRun: true,
    timeoutTicks: 40,
  });
  assert.equal(calls[0].timeoutMs, 40 * 50 + 10000);
  assert.deepEqual(calls[0].payload, {
    op: "equipmentAction",
    action: "best",
    mode: "tool",
    targetPos: [4, 60, 4],
    dryRun: true,
    timeoutTicks: 40,
  });
});
