import test from "node:test";
import assert from "node:assert/strict";
import { runBuildScriptInline } from "../src/capabilities/build/sandbox.js";
import type { Palette, PaletteEntry, WorldSample } from "../src/core/domain.js";

const ids = [
  "minecraft:stone",
  "minecraft:oak_planks",
  "minecraft:dirt",
  "minecraft:glass",
  "minecraft:water",
  "minecraft:torch",
  "minecraft:air",
];

const blocks: PaletteEntry[] = ids
  .filter((id) => id !== "minecraft:air")
  .map((id) => ({
    id,
    hex: "#888888",
    category: "other",
    tags: [],
    full: id !== "minecraft:water" && id !== "minecraft:torch",
  }));

const palette: Palette = { mc: "test", hash: "test", blocks, allBlocks: ids };
const player = {
  x: 0, y: 64, z: 0, eyeY: 66, yaw: 0, pitch: 0,
  dimension: "minecraft:overworld", creative: true, opLevel: 2,
  strategy: "direct", reach: 5, inWorld: true,
};

function run(script: string, world?: WorldSample) {
  return runBuildScriptInline(script, {
    player,
    palette,
    anchor: [0, 0, 0],
    timeoutMs: 5000,
    maxOps: 200000,
    world,
  });
}

const sample: WorldSample = {
  blocks: {
    from: [0, 0, 0],
    to: [3, 2, 3],
    blockTable: ["minecraft:stone", "minecraft:water", "minecraft:torch"],
    cells: [
      [0, 0, 0, 0], // stone
      [1, 0, 0, 1], // water
      [2, 0, 0, 2], // torch
    ],
  },
};

test("b.peek / b.isAir / b.isSolid / b.isFluid read overlay over worldSample", () => {
  const result = run(
    `
    const before = {
      stone: b.peek([0, 0, 0]),
      water: b.peek([1, 0, 0]),
      torch: b.peek([2, 0, 0]),
      airInSample: b.peek([3, 0, 0]),
      outside: b.peek([10, 0, 0]),
      stoneSolid: b.isSolid([0, 0, 0]),
      waterFluid: b.isFluid([1, 0, 0]),
      waterSolid: b.isSolid([1, 0, 0]),
      torchSolid: b.isSolid([2, 0, 0]),
      airFlag: b.isAir([3, 0, 0]),
    };
    b.set([3, 0, 0], 'oak_planks');
    const after = {
      planks: b.peek([3, 0, 0]),
      planksSolid: b.isSolid([3, 0, 0]),
      planksAir: b.isAir([3, 0, 0]),
    };
    b.meta({ before, after });
    `,
    sample,
  );
  assert.equal(result.error, undefined);
  const meta = result.meta as { before: Record<string, unknown>; after: Record<string, unknown> };
  assert.equal(meta.before.stone, "minecraft:stone");
  assert.equal(meta.before.water, "minecraft:water");
  assert.equal(meta.before.torch, "minecraft:torch");
  assert.equal(meta.before.airInSample, "minecraft:air");
  assert.equal(meta.before.outside, null);
  assert.equal(meta.before.stoneSolid, true);
  assert.equal(meta.before.waterFluid, true);
  assert.equal(meta.before.waterSolid, false);
  assert.equal(meta.before.torchSolid, false);
  assert.equal(meta.before.airFlag, true);
  assert.equal(meta.after.planks, "minecraft:oak_planks");
  assert.equal(meta.after.planksSolid, true);
  assert.equal(meta.after.planksAir, false);
});

test("b.withMask supports onlyAir, replace, keep, inside and nesting", () => {
  const result = run(
    `
    b.withMask('onlyAir', () => {
      b.box([0, 0, 0], [3, 0, 0], 'oak_planks');
    });
    b.withMask({ replace: 'stone' }, () => {
      b.box([0, 0, 0], [2, 0, 0], 'dirt');
    });
    b.withMask({ inside: { from: [1, 1, 1], to: [2, 1, 1] } }, () => {
      b.box([0, 1, 1], [3, 1, 1], 'glass');
    });
    `,
    sample,
  );
  assert.equal(result.error, undefined);
  const map = new Map(result.ops.map((o) => [`${o.x},${o.y},${o.z}`, o.block]));
  assert.equal(map.get("0,0,0"), "minecraft:dirt"); // replaced stone
  assert.equal(map.get("1,0,0"), undefined); // water not touched by onlyAir or replace:stone
  assert.equal(map.get("2,0,0"), undefined); // torch not touched
  assert.equal(map.get("3,0,0"), "minecraft:oak_planks"); // air filled by onlyAir
  assert.equal(map.get("0,1,1"), undefined); // outside inside box
  assert.equal(map.get("1,1,1"), "minecraft:glass");
  assert.equal(map.get("2,1,1"), "minecraft:glass");
  assert.equal(map.get("3,1,1"), undefined);
  assert.ok((result.stats.maskedSkips ?? 0) > 0);
});

test("minimal diff automatically skips unchanged blocks against worldSample.blocks", () => {
  const result = run(
    `
    // [0,0,0] is already stone; [3,0,0] is already air; [1,0,0] changes water -> stone
    b.set([0, 0, 0], 'stone');
    b.set([3, 0, 0], 'air');
    b.set([1, 0, 0], 'stone');
    `,
    sample,
  );
  assert.equal(result.error, undefined);
  assert.equal(result.ops.length, 1);
  assert.deepEqual(result.ops[0], { x: 1, y: 0, z: 0, block: "minecraft:stone" });
  assert.equal(result.stats.unchangedSkipped, 2);
});

test("b.diffOnly(false) disables automatic diff pruning", () => {
  const result = run(
    `
    b.diffOnly(false);
    b.set([0, 0, 0], 'stone');
    b.set([1, 0, 0], 'stone');
    `,
    sample,
  );
  assert.equal(result.error, undefined);
  assert.equal(result.ops.length, 2);
  assert.equal(result.stats.unchangedSkipped, 0);
});
