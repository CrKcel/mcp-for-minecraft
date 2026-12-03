import test from "node:test";
import assert from "node:assert/strict";
import { runBuildScriptInline } from "../src/capabilities/build/sandbox.js";
import type { Palette, PaletteEntry } from "../src/core/domain.js";

const bool = ["true", "false"];
const dirs = ["north", "east", "south", "west"];
const stairShapes = ["straight", "inner_left", "inner_right", "outer_left", "outer_right"];

const schemas: Record<string, Record<string, string[]>> = {
  "minecraft:oak_planks": {},
  "minecraft:oak_stairs": { facing: dirs, half: ["top", "bottom"], shape: stairShapes, waterlogged: bool },
  "minecraft:oak_slab": { type: ["top", "bottom", "double"], waterlogged: bool },
  "minecraft:oak_fence": { north: bool, east: bool, south: bool, west: bool, waterlogged: bool },
  "minecraft:oak_fence_gate": { facing: dirs, open: bool, powered: bool, in_wall: bool },
  "minecraft:oak_trapdoor": {
    facing: dirs, half: ["top", "bottom"], open: bool, powered: bool, waterlogged: bool,
  },
  "minecraft:oak_door": {
    facing: dirs, half: ["upper", "lower"], hinge: ["left", "right"], open: bool, powered: bool,
  },
  "minecraft:glass_pane": { north: bool, east: bool, south: bool, west: bool, waterlogged: bool },
  "minecraft:stone_bricks": {},
  "minecraft:stone_brick_stairs": { facing: dirs, half: ["top", "bottom"], shape: stairShapes, waterlogged: bool },
  "minecraft:stone_brick_slab": { type: ["top", "bottom", "double"], waterlogged: bool },
  "minecraft:stone_brick_wall": {
    north: ["none", "low", "tall"], east: ["none", "low", "tall"],
    south: ["none", "low", "tall"], west: ["none", "low", "tall"], up: bool, waterlogged: bool,
  },
};

const nonFull = /(_stairs|_slab|_fence|_fence_gate|_trapdoor|_door|_pane|_wall)$/;
const ids = [
  "minecraft:oak_planks", "minecraft:oak_stairs", "minecraft:oak_slab", "minecraft:oak_fence",
  "minecraft:oak_fence_gate", "minecraft:oak_trapdoor", "minecraft:oak_door", "minecraft:glass_pane",
  "minecraft:stone_bricks", "minecraft:stone_brick_stairs", "minecraft:stone_brick_slab",
  "minecraft:stone_brick_wall", "minecraft:air",
];

const blocks: PaletteEntry[] = ids
  .filter((id) => id !== "minecraft:air")
  .map((id) => ({
    id,
    hex: "#888888",
    category: "other",
    tags: id.endsWith("_fence") ? ["minecraft:fences", "minecraft:wooden_fences"] : [],
    full: !nonFull.test(id),
    ...(schemas[id] ? { props: schemas[id] } : {}),
  }));

const palette: Palette = {
  mc: "test",
  hash: "test",
  blocks,
  allBlocks: ids,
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

function run(script: string) {
  return runBuildScriptInline(script, {
    player,
    palette,
    anchor: [0, 0, 0],
    timeoutMs: 5000,
    maxOps: 200000,
  });
}

function find(result: ReturnType<typeof run>, x: number, y: number, z: number) {
  return result.ops.find((op) => op.x === x && op.y === y && op.z === z)?.block;
}

test("material family exposes trapdoor and door forms", () => {
  const result = run(`
    const m = mat.family('oak_planks');
    console.log(JSON.stringify({ trapdoor: m.trapdoor, door: m.door, gate: m.fence_gate }));
  `);
  const payload = JSON.parse(result.logs[0]);
  assert.equal(payload.trapdoor, "minecraft:oak_trapdoor");
  assert.equal(payload.door, "minecraft:oak_door");
  assert.equal(payload.gate, "minecraft:oak_fence_gate");
});

test("stair, slab, trapdoor and fence gate helpers set intuitive states", () => {
  const result = run(`
    b.stair({ at:[0,0,0], facing:'east', half:'top', material:'oak_planks' });
    b.slab({ at:[1,0,0], type:'top', material:'oak_planks' });
    b.trapdoor({ at:[2,0,0], on:'north', half:'top', material:'oak_planks' });
    b.fenceGate({ at:[3,0,0], facing:'north', open:true, material:'oak_planks' });
  `);
  assert.equal(find(result, 0, 0, 0), "minecraft:oak_stairs[facing=east,half=top,shape=straight]");
  assert.equal(find(result, 1, 0, 0), "minecraft:oak_slab[type=top]");
  assert.equal(
    find(result, 2, 0, 0),
    "minecraft:oak_trapdoor[facing=north,half=top,open=false,powered=false,waterlogged=false]",
  );
  assert.equal(
    find(result, 3, 0, 0),
    "minecraft:oak_fence_gate[facing=north,in_wall=false,open=true,powered=false]",
  );
});

test("mount rotates coordinates and block states onto a wall face", () => {
  const result = run(`
    b.mount({ at:[10,0,0], face:'west' }, () => {
      b.set([0,0,0], 'minecraft:oak_stairs[facing=south,half=bottom]');
      b.set([1,0,0], 'minecraft:stone_bricks');
      b.set([0,0,1], 'minecraft:oak_trapdoor[facing=south,half=bottom,open=false]');
    });
  `);
  assert.equal(find(result, 10, 0, 0), "minecraft:oak_stairs[facing=west,half=bottom,shape=straight]");
  assert.equal(find(result, 10, 0, 1), "minecraft:stone_bricks");
  assert.equal(
    find(result, 9, 0, 0),
    "minecraft:oak_trapdoor[facing=west,half=bottom,open=false]",
  );
});

test("stamp places a 2D pattern with a legend", () => {
  const result = run(`
    b.stamp([
      'S S',
      'BBB'
    ], {
      at:[0,0,0], face:'south',
      legend: { S:'minecraft:oak_slab[type=top]', B:'minecraft:stone_bricks' }
    });
  `);
  assert.equal(find(result, 0, 1, 0), "minecraft:oak_slab[type=top]");
  assert.equal(find(result, 2, 1, 0), "minecraft:oak_slab[type=top]");
  assert.equal(find(result, 0, 0, 0), "minecraft:stone_bricks");
  assert.equal(find(result, 1, 0, 0), "minecraft:stone_bricks");
  assert.equal(find(result, 2, 0, 0), "minecraft:stone_bricks");
});

test("stairPath handles an L-shaped run and derives corner shapes", () => {
  const result = run(`
    b.stairPath({
      from:[0,0,0], points:[[3,0],[3,3]], width:1, rise:1,
      material:'oak_planks'
    });
  `);
  assert.equal(find(result, 0, 0, 0), "minecraft:oak_stairs[facing=east,half=bottom,shape=straight]");
  assert.equal(find(result, 3, 3, 0), "minecraft:oak_stairs[facing=east,half=bottom,shape=straight]");
  assert.ok(find(result, 3, 6, 3)?.includes("facing=south"));
});

test("balustrade adds posts, caps and connected rails", () => {
  const result = run(`
    b.balustrade({ from:[0,0,0], to:[7,0,0], material:'oak_planks', postEvery:4, postHeight:2 });
  `);
  assert.equal(find(result, 0, 0, 0), "minecraft:oak_planks");
  assert.equal(find(result, 0, 2, 0), "minecraft:oak_slab[type=top]");
  assert.equal(find(result, 4, 0, 0), "minecraft:oak_planks");
  assert.equal(find(result, 7, 0, 0), "minecraft:oak_planks");
  assert.match(find(result, 2, 0, 0) ?? "", /^minecraft:oak_fence\[east=true,north=false,south=false,west=true]$/);
});

test("trim, shutter and hatch place oriented detail blocks", () => {
  const result = run(`
    b.trim({ at:[0,0,0], face:'south', length:2, style:'cornice', material:'oak_planks' });
    b.shutter({ at:[4,0,0], face:'south', width:1, height:2, material:'oak_planks' });
    b.hatch({ at:[6,0,0], material:'oak_planks', open:true });
  `);
  assert.equal(find(result, 0, 0, 0), "minecraft:oak_stairs[facing=north,half=top,shape=straight]");
  assert.equal(find(result, 0, 0, 1), "minecraft:oak_slab[type=top]");
  assert.equal(find(result, 4, 0, 0), "minecraft:oak_trapdoor[facing=south,half=bottom,open=true]");
  assert.equal(find(result, 4, 1, 0), "minecraft:oak_trapdoor[facing=south,half=top,open=true]");
  assert.equal(find(result, 6, 0, 0), "minecraft:oak_trapdoor[facing=south,half=bottom,open=true]");
});

test("pergola, trellis and arch produce plausible detail volumes", () => {
  const pergola = run(`
    b.pergola({ from:[0,0,0], to:[6,0,6], height:3, material:'oak_planks', postEvery:3 });
  `);
  assert.equal(find(pergola, 0, 0, 0), "minecraft:oak_planks");
  assert.ok(pergola.ops.some((op) => op.y === 3 && op.block.includes("oak_slab")));

  const trellis = run(`
    b.trellis({ at:[0,0,0], face:'south', width:4, height:4, material:'oak_planks', spacing:2 });
  `);
  assert.ok(trellis.ops.some((op) => op.block.startsWith("minecraft:oak_fence")));

  const arch = run(`
    b.arch({ at:[0,0,0], face:'south', width:5, height:3, material:'stone_bricks', carve:true });
  `);
  assert.ok(arch.ops.some((op) => op.block === "minecraft:air"));
  assert.ok(arch.ops.some((op) => op.block === "minecraft:stone_bricks"));
});
