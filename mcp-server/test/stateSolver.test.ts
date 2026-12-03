import test from "node:test";
import assert from "node:assert/strict";
import { runBuildScriptInline } from "../src/capabilities/build/sandbox.js";
import type { Palette, PaletteEntry } from "../src/core/domain.js";

const bool = ["true", "false"];
const dirs = ["north", "east", "south", "west"];
const stairShapes = ["straight", "inner_left", "inner_right", "outer_left", "outer_right"];

const schemas: Record<string, Record<string, string[]>> = {
  "minecraft:oak_stairs": { facing: dirs, half: ["top", "bottom"], shape: stairShapes, waterlogged: bool },
  "minecraft:stone_brick_stairs": { facing: dirs, half: ["top", "bottom"], shape: stairShapes, waterlogged: bool },
  "minecraft:oak_slab": { type: ["top", "bottom", "double"], waterlogged: bool },
  "minecraft:oak_fence": { north: bool, east: bool, south: bool, west: bool, waterlogged: bool },
  "minecraft:oak_fence_gate": { facing: dirs, open: bool, powered: bool, in_wall: bool },
  "minecraft:stone_brick_wall": {
    north: ["none", "low", "tall"], east: ["none", "low", "tall"],
    south: ["none", "low", "tall"], west: ["none", "low", "tall"],
    up: bool, waterlogged: bool,
  },
  "minecraft:glass_pane": { north: bool, east: bool, south: bool, west: bool, waterlogged: bool },
  "minecraft:iron_bars": { north: bool, east: bool, south: bool, west: bool, waterlogged: bool },
  "minecraft:oak_trapdoor": {
    facing: dirs, half: ["top", "bottom"], open: bool, powered: bool, waterlogged: bool,
  },
};

const entries: Array<[string, boolean]> = [
  ["minecraft:oak_stairs", false],
  ["minecraft:stone_brick_stairs", false],
  ["minecraft:oak_slab", false],
  ["minecraft:oak_fence", false],
  ["minecraft:oak_fence_gate", false],
  ["minecraft:stone_brick_wall", false],
  ["minecraft:glass_pane", false],
  ["minecraft:iron_bars", false],
  ["minecraft:oak_trapdoor", false],
  ["minecraft:oak_planks", true],
  ["minecraft:stone", true],
  ["minecraft:stone_bricks", true],
  ["minecraft:glass", true],
  ["minecraft:air", false],
];

const blocks: PaletteEntry[] = entries.map(([id, full]) => ({
  id,
  hex: "#888888",
  category: "other",
  tags: id.endsWith("_fence") ? ["minecraft:fences", "minecraft:wooden_fences"] : [],
  full,
  ...(schemas[id] ? { props: schemas[id] } : {}),
}));

const palette: Palette = {
  mc: "test",
  hash: "test",
  blocks: blocks.filter((entry) => entry.id !== "minecraft:air"),
  allBlocks: entries.map(([id]) => id),
};

const player = {
  x: 0,
  y: 64,
  z: 0,
  eyeY: 66,
  yaw: 0,
  pitch: 0,
  dimension: "minecraft:overworld",
  creative: true,
  opLevel: 2,
  strategy: "direct",
  reach: 5,
  inWorld: true,
};

function run(script: string, extra: { autoState?: boolean; world?: any } = {}) {
  return runBuildScriptInline(script, {
    player,
    palette,
    anchor: [0, 0, 0],
    timeoutMs: 5000,
    maxOps: 200000,
    ...extra,
  });
}

function find(result: ReturnType<typeof run>, x: number, y: number, z: number) {
  return result.ops.find((op) => op.x === x && op.y === y && op.z === z)?.block;
}

test("stair shapes are derived from neighbouring stairs (outer corner)", () => {
  const result = run(`
    b.set([0,0,0], 'minecraft:oak_stairs[facing=north]');
    b.set([0,0,-1], 'minecraft:stone_brick_stairs[facing=east]');
  `);
  assert.equal(find(result, 0, 0, 0), "minecraft:oak_stairs[facing=north,shape=outer_right]");
  assert.equal(find(result, 0, 0, -1), "minecraft:stone_brick_stairs[facing=east,shape=straight]");
});

test("stair shapes are derived from neighbouring stairs (inner corner and top half)", () => {
  const result = run(`
    b.set([1,1,1], 'minecraft:oak_stairs[facing=north,half=top]');
    b.set([1,1,2], 'minecraft:stone_brick_stairs[facing=east,half=top]');
  `);
  assert.equal(
    find(result, 1, 1, 1),
    "minecraft:oak_stairs[facing=north,half=top,shape=inner_right]",
  );
});

test("explicit stair shapes and autoState:false are preserved", () => {
  const explicit = run(`
    b.set([0,0,0], 'minecraft:oak_stairs[facing=north,shape=inner_left]');
    b.set([0,0,-1], 'minecraft:stone_brick_stairs[facing=east]');
  `);
  assert.equal(
    find(explicit, 0, 0, 0),
    "minecraft:oak_stairs[facing=north,shape=inner_left]",
  );

  const off = run(
    `
      b.set([0,0,0], 'minecraft:oak_stairs[facing=north]');
      b.set([0,0,-1], 'minecraft:stone_brick_stairs[facing=east]');
    `,
    { autoState: false },
  );
  assert.equal(find(off, 0, 0, 0), "minecraft:oak_stairs[facing=north]");
});

test("fences connect to solid blocks and fence gates across materials", () => {
  const solid = run(`
    b.set([0,0,0], 'minecraft:oak_fence');
    b.set([1,0,0], 'minecraft:stone');
  `);
  assert.match(find(solid, 0, 0, 0) ?? "", /east=true/);

  const gate = run(`
    b.set([0,0,0], 'minecraft:oak_fence');
    b.set([1,0,0], 'minecraft:oak_fence_gate[facing=north]');
  `);
  assert.match(find(gate, 0, 0, 0) ?? "", /east=true/);
  assert.match(find(gate, 1, 0, 0) ?? "", /in_wall=false/);
});

test("walls connect to solid blocks with low sides unless covered above", () => {
  const result = run(`
    b.set([0,0,0], 'minecraft:stone_brick_wall');
    b.set([1,0,0], 'minecraft:stone');
  `);
  // Vanilla: side height depends on the block above the wall, not the neighbour.
  const wall = find(result, 0, 0, 0) ?? "";
  assert.match(wall, /east=low/);
  assert.match(wall, /north=none/);
  // Vanilla: a single end connection still rises the centre post; only a
  // straight line (two opposite connections) or four-way junction stays flat.
  assert.match(wall, /up=true/);

  const covered = run(`
    b.set([0,0,0], 'minecraft:stone_brick_wall');
    b.set([1,0,0], 'minecraft:stone');
    b.set([0,1,0], 'minecraft:stone');
  `);
  assert.match(find(covered, 0, 0, 0) ?? "", /east=tall/);
});

test("straight wall lines stay flat and corners rise", () => {
  const line = run(`
    b.set([0,0,0], 'minecraft:stone_brick_wall');
    b.set([1,0,0], 'minecraft:stone_brick_wall');
  `);
  assert.match(find(line, 0, 0, 0) ?? "", /up=true/);
  assert.match(find(line, 1, 0, 0) ?? "", /up=true/);

  const straight = run(`
    b.set([-1,0,0], 'minecraft:stone_brick_wall');
    b.set([0,0,0], 'minecraft:stone_brick_wall');
    b.set([1,0,0], 'minecraft:stone_brick_wall');
  `);
  assert.match(find(straight, 0, 0, 0) ?? "", /up=false/);
});

test("panes and bars connect to panes, bars and solid blocks", () => {
  const result = run(`
    b.set([0,0,0], 'minecraft:glass_pane');
    b.set([1,0,0], 'minecraft:stone');
    b.set([0,0,1], 'minecraft:iron_bars');
  `);
  assert.match(find(result, 0, 0, 0) ?? "", /east=true/);
  assert.match(find(result, 0, 0, 0) ?? "", /south=true/);
  assert.match(find(result, 0, 0, 1) ?? "", /north=true/);
});

test("world context participates in boundary connections", () => {
  const result = run(
    `
      b.set([0,0,0], 'minecraft:oak_fence');
    `,
    {
      world: {
        blocks: {
          from: [-1, 0, 0],
          to: [1, 0, 0],
          blockTable: ["minecraft:stone"],
          cells: [[1, 0, 0, 0]],
        },
      },
    },
  );
  assert.match(find(result, 0, 0, 0) ?? "", /east=true/);
});

test("autoState reports derived changes and boundary sensitivity", () => {
  const result = run(`
    b.set([0,0,0], 'minecraft:oak_fence');
    b.set([1,0,0], 'minecraft:stone');
    b.set([3,3,3], 'minecraft:oak_stairs[facing=north]');
  `);
  assert.ok(result.autoState);
  assert.ok((result.autoState?.shapes ?? 0) >= 1);
  assert.ok((result.autoState?.connections ?? 0) >= 1);
  assert.ok((result.autoState?.boundarySensitive ?? 0) >= 1);
  assert.ok(result.autoState?.warnings.some((line) => line.includes("worldSample.blocks")));
});
