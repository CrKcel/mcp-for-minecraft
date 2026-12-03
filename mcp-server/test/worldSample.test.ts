import test from "node:test";
import assert from "node:assert/strict";
import { runBuildScriptInline } from "../src/capabilities/build/sandbox.js";
import type { Palette, PaletteEntry } from "../src/core/domain.js";

const bool = ["true", "false"];
const dirs = ["north", "east", "south", "west"];
const stairShapes = ["straight", "inner_left", "inner_right", "outer_left", "outer_right"];

const schemas: Record<string, Record<string, string[]>> = {
  "minecraft:oak_stairs": { facing: dirs, half: ["top", "bottom"], shape: stairShapes, waterlogged: bool },
  "minecraft:oak_fence": { north: bool, east: bool, south: bool, west: bool, waterlogged: bool },
  "minecraft:oak_slab": { type: ["top", "bottom", "double"], waterlogged: bool },
  "minecraft:oak_trapdoor": { facing: dirs, half: ["top", "bottom"], open: bool, powered: bool, waterlogged: bool },
};

const ids = [
  "minecraft:oak_stairs", "minecraft:oak_fence", "minecraft:oak_slab",
  "minecraft:oak_trapdoor", "minecraft:stone", "minecraft:oak_planks", "minecraft:air",
];
const nonFull = /(_stairs|_slab|_fence|_trapdoor)$/;
const blocks: PaletteEntry[] = ids
  .filter((id) => id !== "minecraft:air")
  .map((id) => ({
    id,
    hex: "#888888",
    category: "other",
    tags: [],
    full: !nonFull.test(id),
    ...(schemas[id] ? { props: schemas[id] } : {}),
  }));
const palette: Palette = { mc: "test", hash: "test", blocks, allBlocks: ids };

const player = {
  x: 0, y: 64, z: 0, eyeY: 66, yaw: 0, pitch: 0,
  dimension: "minecraft:overworld", creative: true, opLevel: 2,
  strategy: "direct", reach: 5, inWorld: true,
};

function run(script: string, world?: unknown) {
  return runBuildScriptInline(script, {
    player,
    palette,
    anchor: [0, 0, 0],
    timeoutMs: 5000,
    maxOps: 200000,
    world,
  });
}

const sample = {
  blocks: {
    from: [0, 0, 0],
    to: [1, 0, 1],
    blockTable: [
      "minecraft:oak_stairs[facing=north,shape=inner_left]",
      "minecraft:oak_fence[east=true,north=false,south=false,west=false]",
      "minecraft:stone",
    ],
    cells: [
      [0, 0, 0, 0],
      [1, 0, 0, 1],
      [0, 0, 1, 2],
    ],
  },
};

test("world.getBlock and world.blocks expose prefetched states", () => {
  const result = run(
    `
      console.log(JSON.stringify({
        stair: world.getBlock(0,0,0),
        outside: world.getBlock(5,0,5),
        loaded: world.loaded(0,0),
        blocks: world.blocks([0,0,0],[1,0,1]).length,
        each: world.eachBlock([0,0,0],[1,0,1], function () {})
      }));
    `,
    sample,
  );
  const payload = JSON.parse(result.logs[0]);
  assert.equal(payload.stair, "minecraft:oak_stairs[facing=north,shape=inner_left]");
  assert.equal(payload.outside, null);
  assert.equal(payload.loaded, true);
  assert.equal(payload.blocks, 3);
  assert.equal(payload.each, 3);
});

test("snapshotRegion imports, offsets, rotates and derives states", () => {
  const result = run(
    `
      console.log('count=' + b.snapshotRegion([0,0,0], [1,0,1], {
        offset:[10,0,0], rotate:90, includeAir:false
      }));
    `,
    sample,
  );
  assert.match(result.logs[0], /count=3/);
  const stair = result.ops.find((op) => op.x === 11 && op.y === 0 && op.z === 0);
  const fence = result.ops.find((op) => op.x === 11 && op.y === 0 && op.z === 1);
  const stone = result.ops.find((op) => op.x === 10 && op.y === 0 && op.z === 0);
  assert.ok(stone);
  assert.equal(stair?.block, "minecraft:oak_stairs[facing=east,shape=straight]");
  assert.match(fence?.block ?? "", /^minecraft:oak_fence\[/);
  assert.match(fence?.block ?? "", /north=false/);
});

test("snapshotRegion can keep explicit derived states", () => {
  const result = run(
    `
      b.snapshotRegion([0,0,0], [1,0,1], { offset:[20,0,0], deriveStates:false });
    `,
    sample,
  );
  const stair = result.ops.find((op) => op.x === 20 && op.y === 0 && op.z === 0);
  assert.equal(stair?.block, "minecraft:oak_stairs[facing=north,shape=inner_left]");
});

test("snapshotRegion requires worldSample.blocks", () => {
  const result = run(`b.snapshotRegion([0,0,0], [1,0,1], {});`);
  assert.match(result.error ?? "", /worldSample\.blocks/);
});
