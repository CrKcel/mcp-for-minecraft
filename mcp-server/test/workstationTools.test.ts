import test from "node:test";
import assert from "node:assert/strict";
import { workstationToolDefinitions } from "../src/capabilities/survival/workstationTools.js";
import { stubMod, toolNamed } from "./survivalStub.js";

const definitions = (mod: ReturnType<typeof stubMod>["mod"]) => workstationToolDefinitions(mod);

test("workstation tool is registered with survival docs", () => {
  const { mod } = stubMod();
  const names = definitions(mod).map((tool) => tool.name);
  assert.deepEqual(names, ["use_workstation"]);
  for (const tool of definitions(mod)) {
    assert.ok(tool.title && tool.summary && tool.description.length > 40, `${tool.name} needs docs`);
  }
});

test("use_workstation anvil maps base/addition/name onto the workstation op", async () => {
  const { mod, calls } = stubMod();
  await toolNamed(definitions(mod), "use_workstation").handler({
    station: "anvil",
    pos: [3, 64, 4],
    base: "minecraft:diamond_sword",
    addition: 1,
    name: "Blade",
    timeoutTicks: 60,
  });
  assert.equal(calls[0].timeoutMs, 60 * 50 + 10000);
  assert.deepEqual(calls[0].payload, {
    op: "workstation",
    station: "anvil",
    action: "use",
    pos: [3, 64, 4],
    base: "minecraft:diamond_sword",
    addition: 1,
    name: "Blade",
    timeoutTicks: 60,
  });
});

test("use_workstation enchanting_table sends lapis and the selected option", async () => {
  const { mod, calls } = stubMod();
  await toolNamed(definitions(mod), "use_workstation").handler({
    station: "enchanting_table",
    item: "minecraft:diamond_sword",
    lapis: 2,
    option: 3,
    take: false,
  });
  assert.deepEqual(calls[0].payload, {
    op: "workstation",
    station: "enchanting_table",
    action: "use",
    item: "minecraft:diamond_sword",
    lapis: 2,
    option: 3,
    take: false,
  });
});

test("use_workstation grindstone forwards one or two inputs", async () => {
  const { mod, calls } = stubMod();
  await toolNamed(definitions(mod), "use_workstation").handler({
    station: "grindstone",
    items: ["minecraft:diamond_sword", 1],
    keepOpen: true,
  });
  assert.deepEqual(calls[0].payload, {
    op: "workstation",
    station: "grindstone",
    action: "use",
    items: ["minecraft:diamond_sword", 1],
    keepOpen: true,
  });
});
