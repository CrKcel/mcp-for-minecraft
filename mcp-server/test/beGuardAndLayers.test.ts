import test from "node:test";
import assert from "node:assert/strict";
import { runBuildScriptInline } from "../src/capabilities/build/sandbox.js";
import type { Palette, PaletteEntry, WorldSample } from "../src/core/domain.js";

const ids = [
  "minecraft:stone",
  "minecraft:chest",
  "minecraft:oak_planks",
  "minecraft:grass_block",
  "minecraft:air",
];

const palette: Palette = {
  mc: "test",
  hash: "test",
  blocks: ids
    .filter((id) => id !== "minecraft:air")
    .map((id) => ({ id, hex: "#888888", category: "other", tags: [], full: true })) as PaletteEntry[],
  allBlocks: ids,
};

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

const beWorld: WorldSample = {
  blocks: {
    from: [0, 0, 0],
    to: [2, 1, 2],
    blockTable: ["minecraft:chest", "minecraft:stone"],
    cells: [
      [1, 0, 1, 0],
      [0, 0, 0, 1],
    ],
    blockEntities: [[1, 0, 1, "minecraft:chest"]],
  },
};

test("block entity guard refuses accidental overwrite by default", () => {
  const result = run(`b.set([1, 0, 1], 'air');`, beWorld);
  assert.ok(result.error);
  assert.match(result.error, /refusing to overwrite block entity minecraft:chest at \(1, 0, 1\)/);
});

test("block entity guard allows overwrite when explicitly opted in via method or mask", () => {
  const res1 = run(
    `
    const bes = world.blockEntities();
    const isBe = world.isBlockEntity([1, 0, 1]);
    b.allowOverwriteBlockEntities(true);
    b.set([1, 0, 1], 'oak_planks');
    b.meta({ count: bes.length, isBe });
    `,
    beWorld,
  );
  assert.equal(res1.error, undefined);
  assert.deepEqual(res1.meta, { count: 1, isBe: true });
  assert.equal(res1.ops.length, 1);

  const res2 = run(
    `
    b.withMask({ allowBlockEntities: true }, () => {
      b.set([1, 0, 1], 'oak_planks');
    });
    `,
    beWorld,
  );
  assert.equal(res2.error, undefined);
  assert.equal(res2.ops.length, 1);
});

test("world.terrainLayers exposes multi-layer overhang and cave surfaces", () => {
  const terrainWorld: WorldSample = {
    terrain: {
      from: [0, 0],
      to: [1, 1],
      step: 1,
      width: 2,
      depth: 2,
      groundY: [72, 64, 64, 64],
      topY: [72, 64, 64, 64],
      waterDepth: [0, 0, 0, 0],
      surface: [0, 0, 0, 0],
      blockTable: ["minecraft:grass_block", "minecraft:stone"],
      layers: [
        [
          [72, null, 0, 0],
          [62, 69, 1, 6],
        ],
        [[64, null, 0, 0]],
        [[64, null, 0, 0]],
        [[64, null, 0, 0]],
      ],
    },
  };
  const result = run(
    `
    const layers = world.terrainLayers(0, 0);
    b.meta({ layers });
    `,
    terrainWorld,
  );
  assert.equal(result.error, undefined);
  assert.deepEqual(result.meta, {
    layers: [
      { groundY: 72, ceilingY: null, surface: "minecraft:grass_block", gapHeight: 0 },
      { groundY: 62, ceilingY: 69, surface: "minecraft:stone", gapHeight: 6 },
    ],
  });
});
