import test from "node:test";
import assert from "node:assert/strict";
import { tradeToolDefinitions } from "../src/capabilities/survival/tradeTools.js";
import { stubMod, toolNamed } from "./survivalStub.js";

const definitions = (mod: ReturnType<typeof stubMod>["mod"]) => tradeToolDefinitions(mod);

test("trade_villager requires an entity reference", async () => {
  const { mod, calls } = stubMod();
  const result = await toolNamed(definitions(mod), "trade_villager").handler({ action: "offers" });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /entity.*type/);
  assert.equal(calls.length, 0);
});

test("trade_villager requires an index when trading", async () => {
  const { mod, calls } = stubMod();
  const result = await toolNamed(definitions(mod), "trade_villager").handler({
    type: "villager",
    action: "trade",
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /index/);
  assert.equal(calls.length, 0);
});

test("trade_villager offers forwards the entity and keeps the 400-tick default timeout", async () => {
  const { mod, calls } = stubMod();
  await toolNamed(definitions(mod), "trade_villager").handler({
    entity: "uuid-1",
    action: "offers",
  });
  assert.equal(calls[0].timeoutMs, 400 * 50 + 10000);
  assert.deepEqual(calls[0].payload, { op: "villager", action: "offers", entity: "uuid-1" });
});

test("trade_villager trade forwards index/count/dryRun", async () => {
  const { mod, calls } = stubMod();
  await toolNamed(definitions(mod), "trade_villager").handler({
    type: "farmer",
    action: "trade",
    index: 4,
    count: 2,
    dryRun: true,
    timeoutTicks: 100,
  });
  assert.equal(calls[0].timeoutMs, 100 * 50 + 10000);
  assert.deepEqual(calls[0].payload, {
    op: "villager",
    action: "trade",
    type: "farmer",
    index: 4,
    count: 2,
    dryRun: true,
    timeoutTicks: 100,
  });
});
