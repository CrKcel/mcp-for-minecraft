import test from "node:test";
import assert from "node:assert/strict";
import { runBuildScript, runBuildScriptInline } from "../src/capabilities/build/sandbox.js";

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
  "minecraft:oak_door",
  "minecraft:oak_sign",
  "minecraft:iron_bars",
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

const bool = ["true", "false"];
const schemas: Record<string, Record<string, string[]>> = {
  "minecraft:stone_brick_stairs": {
    facing: ["north", "east", "south", "west"],
    half: ["top", "bottom"],
    shape: ["straight", "inner_left", "inner_right", "outer_left", "outer_right"],
    waterlogged: bool,
  },
  "minecraft:stone_brick_wall": {
    north: ["none", "low", "tall"],
    east: ["none", "low", "tall"],
    south: ["none", "low", "tall"],
    west: ["none", "low", "tall"],
    up: bool,
    waterlogged: bool,
  },
  "minecraft:oak_stairs": {
    facing: ["north", "east", "south", "west"],
    half: ["top", "bottom"],
    shape: ["straight", "inner_left", "inner_right", "outer_left", "outer_right"],
    waterlogged: bool,
  },
  "minecraft:oak_log": { axis: ["x", "y", "z"] },
  "minecraft:oak_door": {
    facing: ["north", "east", "south", "west"],
    half: ["upper", "lower"],
    hinge: ["left", "right"],
    open: bool,
    powered: bool,
  },
  "minecraft:oak_sign": {
    rotation: Array.from({ length: 16 }, (_, index) => String(index)),
    waterlogged: bool,
  },
  "minecraft:iron_bars": {
    north: bool,
    east: bool,
    south: bool,
    west: bool,
    waterlogged: bool,
  },
  "minecraft:oak_fence": {
    north: bool,
    east: bool,
    south: bool,
    west: bool,
    waterlogged: bool,
  },
  "minecraft:glass_pane": {
    north: bool,
    east: bool,
    south: bool,
    west: bool,
    waterlogged: bool,
  },
};

const palette = {
  mc: "test",
  hash: "test",
  propsVersion: 1,
  blocks: allBlocks
    .filter((id) => id !== "minecraft:air")
    .map((id) => ({
      id,
      hex: colors[id] ?? "#777777",
      category: "other",
      tags: [],
      ...(schemas[id] ? { props: schemas[id] } : {}),
    })),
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
  return runBuildScriptInline(script, { player, palette, anchor, timeoutMs: 5000, maxOps: 200000 });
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
  assert.equal(find(result, 1, 0, 0), "minecraft:stone_brick_stairs[shape=straight]");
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
  assert.equal(find(result, 10, 0, 0), "minecraft:oak_stairs[facing=south,shape=straight]");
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

test("group rotates and mirrors standing sign rotation", () => {
  const rotated = run(`
    b.group({ rotate: 90 }, () => {
      b.sign([0, 0, 0], ['A'], { kind: 'standing' });
    });
  `);
  assert.equal(find(rotated, 0, 0, 0), "minecraft:oak_sign[rotation=4,waterlogged=false]");

  const mirroredZ = run(`
    b.group({ mirror: 'z' }, () => {
      b.sign([0, 0, 0], ['A'], { kind: 'standing' });
    });
  `);
  assert.equal(find(mirroredZ, 0, 0, 0), "minecraft:oak_sign[rotation=8,waterlogged=false]");

  const mirroredX = run(`
    b.group({ mirror: 'x' }, () => {
      b.sign([0, 0, 0], ['A'], { kind: 'standing' });
    });
  `);
  assert.equal(find(mirroredX, 0, 0, 0), "minecraft:oak_sign[rotation=0,waterlogged=false]");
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
  assert.equal(find(result, 3, 0, 0), "minecraft:stone_brick_stairs[facing=south,half=bottom,shape=straight]");
  assert.equal(find(result, 3, 1, 1), "minecraft:stone_brick_stairs[facing=south,half=bottom,shape=straight]");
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

test("stairsRun orients stairs along the run and supports width", () => {
  const result = run(`
    b.stairsRun({ from: [0, 5, 0], to: [3, 2, 0], width: 2, material: mat.family('oak_planks') });
  `);
  assert.equal(find(result, 0, 5, 0), "minecraft:oak_stairs[facing=west,half=bottom,shape=straight]");
  assert.equal(find(result, 0, 5, 1), "minecraft:oak_stairs[facing=west,half=bottom,shape=straight]");
  assert.equal(find(result, 3, 2, 0), "minecraft:oak_stairs[facing=west,half=bottom,shape=straight]");
});

test("finalizeConnections wires adjacent walls automatically", () => {
  const result = run(`
    b.set([0, 0, 0], 'stone_brick_wall');
    b.set([1, 0, 0], 'stone_brick_wall');
  `);
  // Vanilla: wall ends (single connection) keep the centre post.
  assert.equal(
    find(result, 0, 0, 0),
    "minecraft:stone_brick_wall[east=low,north=none,south=none,up=true,west=none]",
  );
  assert.equal(
    find(result, 1, 0, 0),
    "minecraft:stone_brick_wall[east=none,north=none,south=none,up=true,west=low]",
  );
});

test("pattern callback and noise are available", () => {
  const result = run(`
    b.each([0, 0, 0], [3, 0, 3], (p, ix, iy, iz) => {
      const n = noise2(ix, iz, { scale: 2, seed: 7 });
      return n > 0 ? 'stone_bricks' : 'white_wool';
    });
    console.log(fbm2(1.5, 2.5, { scale: 4, seed: 3 }).toFixed(4));
  `);
  assert.equal(result.ops.length, 16);
  assert.ok(result.logs[0].length > 0);
  assert.ok(result.ops.some((op) => op.block === "minecraft:white_wool"));
  assert.ok(result.ops.some((op) => op.block === "minecraft:stone_bricks"));
});

test("group repeats use local variant patterns by default", () => {
  const result = run(`
    const m = mat({ block: 'stone', variants: [['white_wool', 0.5]], seed: 1 });
    b.group({ repeat: { count: 3, step: [10, 0, 0] } }, () => {
      b.each([0, 0, 0], [4, 0, 4], () => m);
    });
  `);
  const pattern = (baseX: number) =>
    result.ops
      .filter((op) => op.x >= baseX && op.x < baseX + 5)
      .map((op) => op.block)
      .join("|");
  assert.equal(pattern(0), pattern(10));
  assert.equal(pattern(0), pattern(20));
});

test("hip and pyramid produce different silhouettes on a rectangular base", () => {
  const hip = run(
    `b.roof({ base:[0,0,0], size:[9,5], height:3, type:'hip', material: mat.family('stone_bricks') });`,
  );
  const pyramid = run(
    `b.roof({ base:[0,0,0], size:[9,5], height:3, type:'pyramid', material: mat.family('stone_bricks') });`,
  );
  const top = (result: ReturnType<typeof run>) => result.ops.filter((op) => op.y === 2);
  assert.equal(top(hip).length, 5);
  assert.equal(top(pyramid).length, 1);
});

test("shell hip roof closes every layer corner", () => {
  const result = run(`
    b.roof({ base:[0,0,0], size:[7,7], height:3, type:'hip',
             material:'stone_bricks', shell:true });
  `);
  for (const [x, y, z] of [
    [0, 0, 0], [6, 0, 0], [0, 0, 6], [6, 0, 6],
    [1, 1, 1], [5, 1, 1], [1, 1, 5], [5, 1, 5],
    [2, 2, 2], [4, 2, 2], [2, 2, 4], [4, 2, 4],
  ]) {
    assert.ok(find(result, x, y, z), `missing roof corner at ${x},${y},${z}`);
  }
});

test("gableEnds fills the end panels with a separate material", () => {
  const result = run(`
    b.roof({ base:[0,0,0], size:[7,5], height:3, type:'gable',
             material: mat.family('stone_bricks'), gableEnds: 'oak_planks' });
  `);
  assert.equal(find(result, 0, 1, 2), "minecraft:oak_planks");
});

test("adjacent railings connect at their shared end", () => {
  const result = run(`
    b.railing({ from:[0,0,0], to:[2,0,0], material:'oak_planks' });
    b.railing({ from:[3,0,0], to:[5,0,0], material:'oak_planks' });
  `);
  assert.match(find(result, 2, 0, 0) ?? "", /east=true/);
  assert.match(find(result, 3, 0, 0) ?? "", /west=true/);
});

test("window panes connect to adjacent window panes", () => {
  const result = run(`
    b.box([0,0,0],[6,2,0], 'stone_bricks');
    b.window({ at:[1,1,0], facing:'south', width:2, height:1, glass:'glass_pane' });
    b.window({ at:[3,1,0], facing:'south', width:2, height:1, glass:'glass_pane' });
  `);
  assert.match(find(result, 2, 1, 0) ?? "", /east=true/);
  assert.match(find(result, 3, 1, 0) ?? "", /west=true/);
});

test("component rewrites are reported separately from user duplicates", () => {
  const result = run(`
    b.box([0,0,0],[4,4,0], 'stone_bricks');
    b.window({ at:[1,1,0], facing:'south', width:2, height:2,
               glass:'glass_pane', frame:'dark_oak_planks' });
  `);
  assert.equal(result.stats.duplicateWrites, 0);
  assert.ok(result.stats.internalOverwrites > 0);
});

test("stairsRun rejects vertical deltas larger than the run", () => {
  const result = run(`b.stairsRun({ from:[0,0,0], to:[2,5,0], material:'oak_planks' });`);
  assert.match(result.error ?? "", /rises\/falls faster/);
});

test("railing rejects a sloped run", () => {
  const result = run(`b.railing({ from:[0,0,0], to:[2,1,0], material:'oak_planks' });`);
  assert.match(result.error ?? "", /level run/);
});

test("script errors include a source location", () => {
  const result = run(`b.set([0,0,0], 'stone');\nthrow new Error('boom');`);
  assert.equal(result.error, "boom");
  assert.match(result.errorLocation ?? "", /^build\.js:\d+:\d+$/);
  assert.match(result.errorStack ?? "", /boom/);
});

test("log output is capped", () => {
  const result = run(`for (let i = 0; i < 500; i++) console.log('line ' + i);`);
  assert.ok(result.logs.length <= 200);
  assert.ok(result.logs.some((line) => line.includes("truncated")));
});

test("copyRegion and moveRegion transform recorded blocks", () => {
  const copied = run(`
    b.box([0,0,0],[1,0,1], 'stone_bricks');
    console.log('copied=' + b.copyRegion([0,0,0],[1,0,1], { offset:[10,0,0] }));
  `);
  assert.equal(copied.ops.filter((op) => op.x >= 10 && op.x <= 11).length, 4);
  assert.ok(find(copied, 0, 0, 0));

  const moved = run(`
    b.box([0,0,0],[1,0,1], 'stone_bricks');
    b.moveRegion([0,0,0],[1,0,1], { offset:[10,0,0] });
  `);
  assert.equal(find(moved, 0, 0, 0), undefined);
  assert.ok(find(moved, 10, 0, 0));
});

test("door places lower and upper halves", () => {
  const result = run(`b.door({ at:[0,0,0], facing:'east', hinge:'right', open:true, block:'oak_door' });`);
  assert.equal(
    find(result, 0, 0, 0),
    "minecraft:oak_door[facing=east,half=lower,hinge=right,open=true]",
  );
  assert.equal(
    find(result, 0, 1, 0),
    "minecraft:oak_door[facing=east,half=upper,hinge=right,open=true]",
  );
});

test("block property values are validated before submission", () => {
  const unknown = run(`b.set([0,0,0], 'stone_brick_stairs[facing=up]');`);
  assert.match(unknown.error ?? "", /invalid value 'up'/);
  const typo = run(`b.set([0,0,0], 'stone_brick_stairs[facing=north,hal=top]');`);
  assert.match(typo.error ?? "", /unknown property 'hal'/);
  const duplicate = run(`b.set([0,0,0], 'stone_brick_stairs[facing=north,facing=east]');`);
  assert.match(duplicate.error ?? "", /duplicate block property/);
});

test("world sample exposes height, top block and loaded columns", () => {
  const result = runBuildScriptInline(
    `
      console.log(JSON.stringify({
        h: world.height(1, 1),
        top: world.topBlock([1, 1]),
        loaded: world.loaded(1, 1),
        missing: world.height(99, 99),
        from: world.from,
        to: world.to
      }));
    `,
    {
      player,
      palette,
      anchor: [0, 0, 0],
      world: {
        heightmap: {
          from: [0, 0],
          to: [2, 2],
          width: 3,
          depth: 3,
          ys: [64, 65, null, 66, 67, 68, null, 69, 70],
          blocks: [
            "minecraft:grass_block",
            "minecraft:stone",
            null,
            "minecraft:dirt",
            "minecraft:grass_block",
            "minecraft:stone",
            null,
            "minecraft:sand",
            "minecraft:stone",
          ],
        },
      },
    },
  );
  const payload = JSON.parse(result.logs[0]);
  assert.equal(payload.h, 67);
  assert.equal(payload.top, "minecraft:grass_block");
  assert.equal(payload.loaded, true);
  assert.equal(payload.missing, null);
  assert.deepEqual(payload.from, [0, 0]);
  assert.deepEqual(payload.to, [2, 2]);
});

test("worker sandbox returns results", async () => {
  const result = await runBuildScript(`b.set([0,0,0], 'stone');`, {
    player,
    palette,
    anchor: [0, 0, 0],
    timeoutMs: 5000,
    maxOps: 200000,
  });
  assert.equal(result.ops.length, 1);
  assert.equal(result.ops[0].block, "minecraft:stone");
});

test("b.mesh supports InstancedMesh and skips invisible nodes", () => {
  const result = run(`
    const geometry = new THREE.BoxGeometry(2, 2, 2);
    const material = new THREE.MeshStandardMaterial({ color: 0x888888 });
    const instanced = new THREE.InstancedMesh(geometry, material, 2);
    const matrix = new THREE.Matrix4();
    instanced.setMatrixAt(0, matrix.makeTranslation(10, 10, 10));
    instanced.setMatrixAt(1, matrix.makeTranslation(20, 10, 10));
    instanced.instanceMatrix.needsUpdate = true;
    b.mesh(instanced);
    const hidden = new THREE.Mesh(geometry, material);
    hidden.visible = false;
    hidden.position.set(30, 0, 0);
    b.mesh(hidden);
  `);
  assert.equal(result.error, undefined);
  assert.ok(find(result, 10, 10, 10));
  assert.ok(find(result, 20, 10, 10));
  assert.equal(find(result, 30, 0, 0), undefined);
});
