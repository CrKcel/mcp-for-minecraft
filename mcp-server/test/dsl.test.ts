import test from "node:test";
import assert from "node:assert/strict";
import { runBuildScript } from "../src/sandbox.js";

const allBlocks = [
  "minecraft:air",
  "minecraft:stone",
  "minecraft:mossy_stone_bricks",
  "minecraft:cracked_stone_bricks",
  "minecraft:stone_bricks",
  "minecraft:stone_brick_stairs",
  "minecraft:stone_brick_slab",
  "minecraft:stone_brick_wall",
  "minecraft:bricks",
  "minecraft:brick_stairs",
  "minecraft:brick_slab",
  "minecraft:oak_planks",
  "minecraft:oak_stairs",
  "minecraft:oak_slab",
  "minecraft:oak_fence",
  "minecraft:oak_fence_gate",
  "minecraft:oak_log",
  "minecraft:glass",
  "minecraft:glass_pane",
  "minecraft:deepslate_tiles",
  "minecraft:deepslate_tile_stairs",
  "minecraft:deepslate_tile_slab",
  "minecraft:deepslate_tile_wall",
  "minecraft:white_wool",
  "minecraft:glowstone",
  "minecraft:air",
];

const colors: Record<string, string> = {
  "minecraft:stone": "#888888",
  "minecraft:stone_bricks": "#9a9a90",
  "minecraft:stone_brick_stairs": "#9a9a90",
  "minecraft:stone_brick_slab": "#9a9a90",
  "minecraft:stone_brick_wall": "#9a9a90",
  "minecraft:oak_planks": "#b8945f",
  "minecraft:oak_stairs": "#b8945f",
  "minecraft:oak_slab": "#b8945f",
  "minecraft:oak_fence": "#b8945f",
  "minecraft:glass": "#a8d8e8",
  "minecraft:white_wool": "#e9ecec",
};

const palette = {
  mc: "test",
  hash: "test",
  blocks: allBlocks
    .filter((id) => id !== "minecraft:air")
    .map((id) => ({ id, hex: colors[id] ?? "#777777", category: "other", tags: [] })),
  allBlocks,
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

function run(script: string, anchor: [number, number, number] = [0, 0, 0]) {
  return runBuildScript(script, { player, palette, anchor, timeoutMs: 5000, maxOps: 200000 });
}

function find(result: ReturnType<typeof run>, x: number, y: number, z: number) {
  return result.ops.find((op) => op.x === x && op.y === y && op.z === z)?.block;
}

test("mat.family resolves stairs, slab and wall forms", () => {
  const result = run(`
    const f = mat.family('stone_bricks');
    b.set([0, 0, 0], f.block);
    b.set([1, 0, 0], f.stairs);
    b.set([2, 0, 0], f.slab);
    b.set([3, 0, 0], f.wall);
    console.log(JSON.stringify({ block: f.block, stairs: f.stairs, slab: f.slab, wall: f.wall }));
  `);
  assert.equal(find(result, 0, 0, 0), "minecraft:stone_bricks");
  assert.equal(find(result, 1, 0, 0), "minecraft:stone_brick_stairs");
  assert.equal(find(result, 2, 0, 0), "minecraft:stone_brick_slab");
  assert.ok(find(result, 3, 0, 0)?.startsWith("minecraft:stone_brick_wall"));
  assert.match(result.logs.join("\n"), /stone_brick_stairs/);
});

test("material variants are deterministic", () => {
  const script = `
    const m = mat({ block: 'stone', variants: [['mossy_stone_bricks', 0.5], ['cracked_stone_bricks', 0.25]] });
    b.each([0, 0, 0], [7, 0, 7], () => m);
  `;
  const a = run(script);
  const b = run(script);
  const idsA = a.ops.map((op) => op.block).sort();
  const idsB = b.ops.map((op) => op.block).sort();
  assert.deepEqual(idsA, idsB);
  assert.equal(new Set(idsA).size, 3);
});

test("group rotate remaps coordinates and block states", () => {
  const result = run(`
    b.group({ at: [10, 0, 0], rotate: 90 }, () => {
      b.set([0, 0, 0], 'minecraft:oak_stairs[facing=east]');
      b.set([1, 0, 0], 'minecraft:oak_log[axis=x]');
    });
  `);
  assert.equal(find(result, 10, 0, 0), "minecraft:oak_stairs[facing=south]");
  assert.equal(find(result, 10, 0, 1), "minecraft:oak_log[axis=z]");
});

test("group mirror flips block states", () => {
  const result = run(`
    b.group({ mirror: 'x' }, () => {
      b.set([2, 0, 0], 'minecraft:oak_stairs[facing=east,shape=outer_left]');
    });
  `);
  assert.equal(find(result, -2, 0, 0), "minecraft:oak_stairs[facing=west,shape=outer_right]");
});

test("nested groups compose transforms", () => {
  const result = run(`
    b.group({ at: [10, 0, 0] }, () => {
      b.group({ at: [2, 0, 0] }, () => {
        b.set([0, 0, 0], 'stone');
      });
    });
  `);
  assert.equal(find(result, 12, 0, 0), "minecraft:stone");
});

test("materials work in box and replaceRecorded", () => {
  const result = run(`
    const m = mat({ block: 'stone', variants: [['mossy_stone_bricks', 1]] });
    b.box([0, 0, 0], [1, 0, 1], m);
    b.replaceRecorded([0, 0, 0], [1, 0, 1], true, 'cracked_stone_bricks');
    console.log(JSON.stringify(b.count()));
  `);
  assert.equal(result.ops.length, 4);
  assert.equal(find(result, 0, 0, 0), "minecraft:cracked_stone_bricks");
});

test("b.mesh voxelizes three.js geometry and maps material colors", () => {
  const result = run(`
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(4, 4, 4),
      new THREE.MeshStandardMaterial({ color: 0x888888 })
    );
    mesh.position.set(10, 10, 10);
    console.log(String(b.mesh(mesh)));
  `);
  assert.ok(result.ops.length > 100 && result.ops.length < 300);
  assert.equal(find(result, 8, 8, 8), "minecraft:stone");
  assert.equal(find(result, 9, 9, 9), undefined);
});

test("b.mesh accepts custom materials and group transforms", () => {
  const result = run(`
    const group = new THREE.Group();
    group.position.set(10, 10, 10);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(3, 3, 3), mat({ block: 'stone_bricks' }));
    group.add(mesh);
    b.mesh(group);
  `);
  assert.ok(result.ops.length > 0);
  assert.equal(find(result, 8, 9, 9), "minecraft:stone_bricks");
});

test("b.mesh solid fills closed meshes and supports interiorMaterial", () => {
  const result = run(`
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(4, 4, 4), mat({ block: 'stone' }));
    mesh.position.set(10, 10, 10);
    b.mesh(mesh, { mode: 'solid', interiorMaterial: 'stone_bricks' });
  `);
  assert.ok(result.ops.length > 200);
  assert.equal(find(result, 9, 9, 9), "minecraft:stone_bricks");
  assert.equal(find(result, 8, 8, 8), "minecraft:stone");
});

test("b.mesh uses per-group materials", () => {
  const result = run(`
    const geometry = new THREE.BoxGeometry(4, 4, 4);
    const materials = [];
    for (let i = 0; i < 6; i++) materials.push(mat({ block: i === 2 ? 'stone_bricks' : 'stone' }));
    const mesh = new THREE.Mesh(geometry, materials);
    mesh.position.set(10, 10, 10);
    b.mesh(mesh);
  `);
  assert.equal(find(result, 10, 12, 10), "minecraft:stone_bricks");
  assert.equal(find(result, 12, 10, 10), "minecraft:stone");
});

test("b.mesh solid warns when the mesh has no interior", () => {
  const result = run(`
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), mat({ block: 'stone' }));
    b.mesh(mesh, { mode: 'solid' });
  `);
  assert.ok(result.ops.length > 0);
  assert.ok(result.logs.some((line) => line.includes("no interior")));
});

test("roof places stairs on slopes and full blocks on the ridge", () => {
  const result = run(`
    const stone = mat.family('stone_bricks');
    b.roof({ base: [0, 0, 0], size: [7, 5], height: 3, type: 'gable', material: stone });
  `);
  assert.equal(find(result, 3, 0, 0), "minecraft:stone_brick_stairs[facing=north,half=bottom]");
  assert.equal(find(result, 3, 1, 1), "minecraft:stone_brick_stairs[facing=north,half=bottom]");
  assert.equal(find(result, 3, 2, 2), "minecraft:stone_bricks");
});

test("window carves glass with a frame", () => {
  const result = run(`
    b.box([0, 0, 0], [4, 3, 0], 'stone_bricks');
    b.window({ at: [1, 1, 0], facing: 'south', width: 2, height: 2, frame: 'oak_planks', glass: 'glass_pane' });
  `);
  assert.equal(
    find(result, 1, 1, 0),
    "minecraft:glass_pane[east=true,north=false,south=false,west=true]",
  );
  assert.equal(find(result, 0, 0, 0), "minecraft:oak_planks");
  assert.equal(find(result, 3, 3, 0), "minecraft:oak_planks");
});

test("railing connects fence segments", () => {
  const result = run(`
    b.railing({ from: [0, 0, 0], to: [3, 0, 0], material: 'oak_planks' });
  `);
  assert.equal(
    find(result, 0, 0, 0),
    "minecraft:oak_fence[east=true,north=false,south=false,west=false]",
  );
  assert.equal(
    find(result, 2, 0, 0),
    "minecraft:oak_fence[east=true,north=false,south=false,west=true]",
  );
});

test("stairsRun faces downhill and supports width", () => {
  const result = run(`
    b.stairsRun({ from: [0, 5, 0], to: [3, 2, 0], width: 2, material: mat.family('oak_planks') });
  `);
  assert.equal(find(result, 0, 5, 0), "minecraft:oak_stairs[facing=east,half=bottom]");
  assert.equal(find(result, 0, 5, 1), "minecraft:oak_stairs[facing=east,half=bottom]");
  assert.equal(find(result, 3, 2, 0), "minecraft:oak_stairs[facing=east,half=bottom]");
});

test("finalizeConnections wires adjacent walls automatically", () => {
  const result = run(`
    b.set([0, 0, 0], 'stone_brick_wall');
    b.set([1, 0, 0], 'stone_brick_wall');
  `);
  assert.equal(
    find(result, 0, 0, 0),
    "minecraft:stone_brick_wall[east=low,north=none,south=none,up=false,west=none]",
  );
  assert.equal(
    find(result, 1, 0, 0),
    "minecraft:stone_brick_wall[east=none,north=none,south=none,up=false,west=low]",
  );
});

test("pattern callback and noise are available", () => {
  const result = run(`
    b.each([0, 0, 0], [3, 0, 3], (p, ix, iz) => {
      const n = noise2(ix, iz, { scale: 2, seed: 7 });
      return n > 0 ? 'stone_bricks' : 'white_wool';
    });
    console.log(fbm2(1.5, 2.5, { scale: 4, seed: 3 }).toFixed(4));
  `);
  assert.equal(result.ops.length, 16);
  assert.ok(result.logs[0].length > 0);
});
