import test from "node:test";
import assert from "node:assert/strict";
import { containerToolDefinitions } from "../src/capabilities/survival/containerTools.js";
import { stubMod, toolNamed } from "./survivalStub.js";

const definitions = (mod: ReturnType<typeof stubMod>["mod"]) => containerToolDefinitions(mod);

test("manage_container open requires a position", async () => {
  const { mod, calls } = stubMod();
  const result = await toolNamed(definitions(mod), "manage_container").handler({ action: "open" });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /pos/);
  assert.equal(calls.length, 0);
});

test("manage_container open maps to containerOpen with a tick-based timeout", async () => {
  const { mod, calls } = stubMod();
  await toolNamed(definitions(mod), "manage_container").handler({
    action: "open",
    pos: [1, 64, 2],
    face: "up",
    timeoutTicks: 40,
  });
  assert.equal(calls[0].timeoutMs, 40 * 50 + 10000);
  assert.deepEqual(calls[0].payload, {
    op: "containerOpen",
    pos: [1, 64, 2],
    face: "up",
    timeoutTicks: 40,
  });
});

test("manage_container read and close do not need a position", async () => {
  const { mod, calls } = stubMod();
  await toolNamed(definitions(mod), "manage_container").handler({ action: "read" });
  await toolNamed(definitions(mod), "manage_container").handler({ action: "close" });
  assert.equal(calls[0].timeoutMs, 15000);
  assert.deepEqual(calls[0].payload, { op: "containerRead" });
  assert.deepEqual(calls[1].payload, { op: "containerClose" });
});

test("manage_container transfer rejects direction together with fromSlots", async () => {
  const { mod, calls } = stubMod();
  const result = await toolNamed(definitions(mod), "manage_container").handler({
    action: "transfer",
    direction: "deposit",
    fromSlots: [9],
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /not both/);
  assert.equal(calls.length, 0);
});

test("manage_container transfer forwards the deposit request and timeout", async () => {
  const { mod, calls } = stubMod();
  await toolNamed(definitions(mod), "manage_container").handler({
    action: "transfer",
    direction: "deposit",
    item: "minecraft:cobblestone",
    count: 32,
    timeoutTicks: 80,
  });
  assert.equal(calls[0].timeoutMs, 80 * 50 + 10000);
  assert.deepEqual(calls[0].payload, {
    op: "containerTransfer",
    direction: "deposit",
    item: "minecraft:cobblestone",
    count: 32,
    timeoutTicks: 80,
  });
});
