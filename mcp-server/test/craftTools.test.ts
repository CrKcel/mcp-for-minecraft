import test from "node:test";
import assert from "node:assert/strict";
import { craftToolDefinitions } from "../src/capabilities/survival/craftTools.js";
import { stubMod, toolNamed } from "./survivalStub.js";

test("query_recipe forwards filters and returns the recipe result", async () => {
  const { mod, calls } = stubMod(() => ({ source: "server", count: 0, total: 0, recipes: [] }));
  const result = await toolNamed(craftToolDefinitions(mod), "query_recipe").handler({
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

test("craft_item requires a recipe identifier", async () => {
  const { mod, calls } = stubMod();
  const result = await toolNamed(craftToolDefinitions(mod), "craft_item").handler({ count: 2 });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /recipe.*displayId.*item/);
  assert.equal(calls.length, 0);
});

test("craft_item forwards the plan and scales the timeout with timeoutTicks", async () => {
  const { mod, calls } = stubMod();
  const result = await toolNamed(craftToolDefinitions(mod), "craft_item").handler({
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

test("craft_item can target a display id and a table position", async () => {
  const { mod, calls } = stubMod();
  await toolNamed(craftToolDefinitions(mod), "craft_item").handler({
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
