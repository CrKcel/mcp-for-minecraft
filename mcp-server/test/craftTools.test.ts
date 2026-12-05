import test from "node:test";
import assert from "node:assert/strict";
import { craftToolDefinitions } from "../src/capabilities/survival/craftTools.js";
import { stubMod, toolNamed } from "./survivalStub.js";

test("craft query forwards filters and returns the recipe result", async () => {
  const { mod, calls } = stubMod(() => ({ source: "server", count: 0, total: 0, recipes: [] }));
  const result = await toolNamed(craftToolDefinitions(mod), "craft").handler({
    action: "query",
    query: "pickaxe",
    type: "crafting",
    craftableOnly: true,
    limit: 10,
  });
  assert.equal(result.isError, undefined);
  assert.equal(calls[0].timeoutMs, 15000);
  assert.deepEqual(calls[0].payload, {
    op: "recipeQuery",
    query: "pickaxe",
    type: "crafting",
    craftableOnly: true,
    limit: 10,
  });
});

test("craft requires a recipe identifier when crafting", async () => {
  const { mod, calls } = stubMod();
  const result = await toolNamed(craftToolDefinitions(mod), "craft").handler({ action: "craft", count: 2 });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /recipe.*displayId.*item/);
  assert.equal(calls.length, 0);
});

test("craft forwards the plan and scales the timeout with timeoutTicks", async () => {
  const { mod, calls } = stubMod();
  const result = await toolNamed(craftToolDefinitions(mod), "craft").handler({
    action: "craft",
    item: "minecraft:oak_planks",
    count: 8,
    station: "auto",
    timeoutTicks: 100,
  });
  assert.equal(result.isError, undefined);
  assert.equal(calls[0].timeoutMs, 100 * 50 + 10000);
  assert.deepEqual(calls[0].payload, {
    op: "craft",
    item: "minecraft:oak_planks",
    count: 8,
    station: "auto",
    timeoutTicks: 100,
  });
});

test("craft can target a display id and a table position", async () => {
  const { mod, calls } = stubMod();
  await toolNamed(craftToolDefinitions(mod), "craft").handler({
    action: "craft",
    displayId: 42,
    tablePos: [10, 64, -3],
    keepOpen: true,
  });
  assert.deepEqual(calls[0].payload, {
    op: "craft",
    displayId: 42,
    tablePos: [10, 64, -3],
    keepOpen: true,
  });
});
