import test from "node:test";
import assert from "node:assert/strict";
import { runBuildScriptInline } from "../src/capabilities/build/sandbox.js";
import { packJobChunks } from "../src/core/opCodec.js";

const bool = ["true", "false"];
const dirs = ["north", "east", "south", "west"];
const rotations = Array.from({ length: 16 }, (_, i) => String(i));

const schemas: Record<string, Record<string, string[]>> = {
  "minecraft:oak_sign": { rotation: rotations, waterlogged: bool },
  "minecraft:oak_wall_sign": { facing: dirs, waterlogged: bool },
  "minecraft:oak_hanging_sign": { rotation: rotations, waterlogged: bool, attached: bool },
  "minecraft:oak_wall_hanging_sign": { facing: dirs, waterlogged: bool },
  "minecraft:red_banner": { rotation: rotations },
  "minecraft:red_wall_banner": { facing: dirs },
  "minecraft:chest": { facing: dirs, type: ["single", "left", "right"], waterlogged: bool },
  "minecraft:barrel": { facing: dirs, open: bool },
  "minecraft:chiseled_bookshelf": {
    facing: dirs,
    slot_0_occupied: bool,
    slot_1_occupied: bool,
    slot_2_occupied: bool,
    slot_3_occupied: bool,
    slot_4_occupied: bool,
    slot_5_occupied: bool,
  },
};

const allBlocks = [
  "minecraft:air",
  "minecraft:oak_sign",
  "minecraft:oak_wall_sign",
  "minecraft:oak_hanging_sign",
  "minecraft:oak_wall_hanging_sign",
  "minecraft:red_banner",
  "minecraft:red_wall_banner",
  "minecraft:chest",
  "minecraft:barrel",
  "minecraft:chiseled_bookshelf",
  "minecraft:oak_sapling",
  "minecraft:potted_oak_sapling",
];

const palette = {
  mc: "test",
  hash: "test",
  propsVersion: 1,
  blocks: Object.entries(schemas).map(([id, props]) => ({
    id,
    hex: "#888888",
    category: "other",
    tags: [],
    props,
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

test("b.sign places a sign block and front/back text", () => {
  const result = run(`
    b.sign([0, 0, 0], ["Welcome", "home"], {
      kind: "wall", facing: "north", color: "blue", glowing: true, waxed: true
    });
  `);
  assert.equal(result.ops.length, 1);
  assert.equal(result.ops[0].block, "minecraft:oak_wall_sign[facing=north,waterlogged=false]");
  assert.equal(result.dataOps.length, 1);
  const nbt = result.dataOps[0].nbt;
  assert.match(nbt, /front_text:/);
  assert.match(nbt, /back_text:/);
  assert.match(nbt, /color:"blue"/);
  assert.match(nbt, /has_glowing_text:1b/);
  assert.match(nbt, /is_waxed:1b/);
  assert.match(nbt, /messages:\["Welcome","home","",""]/);
  assert.equal(result.dataOps[0].x, 0);
});

test("b.itemFrame records an entity with facing, item and flags", () => {
  const result = run(`
    b.itemFrame([2, 3, 4], {
      facing: "north", item: "filled_map", rotation: 3, glow: true, invisible: true, fixed: true
    });
  `);
  assert.equal(result.ops.length, 0);
  assert.equal(result.entityOps.length, 1);
  const entity = result.entityOps[0];
  assert.equal(entity.type, "minecraft:glow_item_frame");
  assert.equal(entity.x, 2);
  assert.equal(entity.y, 3);
  assert.equal(entity.z, 4);
  assert.equal(entity.facing, "north");
  assert.equal(entity.yaw, 180);
  assert.match(entity.nbt, /Item:\{id:"minecraft:filled_map",count:1}/);
  assert.match(entity.nbt, /ItemRotation:3b/);
  assert.match(entity.nbt, /Invisible:1b/);
  assert.match(entity.nbt, /Fixed:1b/);
  assert.doesNotMatch(entity.nbt, /Facing:/);
});

test("decorations follow group rotation and mirror", () => {
  const result = run(`
    b.group({ at: [10, 0, 0], rotate: 90 }, () => {
      b.sign([0, 0, 0], "rotated", { kind: "wall", facing: "east" });
      b.itemFrame([1, 0, 0], { facing: "east", item: "paper" });
    });
    b.group({ mirror: "x" }, () => {
      b.armorStand([2, 0, 0], { yaw: 90 });
    });
  `);
  assert.equal(result.ops[0].block, "minecraft:oak_wall_sign[facing=south,waterlogged=false]");
  assert.deepEqual(result.dataOps[0], {
    x: 10, y: 0, z: 0,
    nbt: result.dataOps[0].nbt,
  });
  const frame = result.entityOps.find((op) => op.type === "minecraft:item_frame");
  assert.ok(frame);
  assert.equal(frame.x, 10);
  assert.equal(frame.z, 1);
  assert.equal(frame.facing, "south");
  assert.equal(frame.yaw, 0);
  const stand = result.entityOps.find((op) => op.type === "minecraft:armor_stand");
  assert.ok(stand);
  assert.equal(stand.x, -2);
  assert.equal(stand.yaw, 270);
});

test("b.container writes chest items with byte slots", () => {
  const result = run(`
    b.container([0, 0, 0], {
      block: "chest", facing: "north",
      items: [{ slot: 0, item: "book", count: 3 }, { slot: 26, item: "paper" }]
    });
  `);
  assert.equal(result.ops[0].block, "minecraft:chest[facing=north,type=single]");
  assert.equal(result.dataOps.length, 1);
  assert.match(result.dataOps[0].nbt, /Items:\[\{Slot:0b,id:"minecraft:book",count:3}/);
  assert.match(result.dataOps[0].nbt, /\{Slot:26b,id:"minecraft:paper",count:1}/);
});

test("b.banner writes patterns and b.flowerPot maps potted blocks", () => {
  const result = run(`
    b.banner([0, 0, 0], {
      kind: "wall", facing: "west", color: "red",
      patterns: [{ pattern: "stripe_top", color: "white" }]
    });
    b.flowerPot([1, 0, 0], "oak_sapling");
  `);
  assert.equal(result.ops[0].block, "minecraft:red_wall_banner[facing=west]");
  assert.equal(result.ops[1].block, "minecraft:potted_oak_sapling");
  assert.match(result.dataOps[0].nbt, /patterns:\[\{pattern:"minecraft:stripe_top",color:"white"}]/);
});

test("b.armorStand writes pose and equipment", () => {
  const result = run(`
    b.armorStand([5, 0, 5], {
      facing: "east",
      pose: { head: [0, 20, 0] },
      arms: true,
      name: "Guard",
      equipment: { head: "iron_helmet", mainhand: "iron_sword" }
    });
  `);
  const stand = result.entityOps[0];
  assert.equal(stand.type, "minecraft:armor_stand");
  assert.equal(stand.facing, "east");
  assert.equal(stand.yaw, 270);
  assert.match(stand.nbt, /Pose:\{Head:\[0f,20f,0f]}/);
  assert.match(stand.nbt, /ShowArms:1b/);
  assert.match(stand.nbt, /CustomName:"Guard"/);
  assert.match(stand.nbt, /ArmorItems:\[\{},\{},\{},\{id:"minecraft:iron_helmet",count:1}]/);
  assert.match(stand.nbt, /HandItems:\[\{id:"minecraft:iron_sword",count:1},\{}]/);
});

test("raw blockData and entity ops pass SNBT through", () => {
  const result = run(`
    b.blockData([0, 0, 0], '{Book:{id:"minecraft:written_book",count:1},Page:0}');
    b.entity("minecraft:painting", [1, 2, 3], {
      facing: "north", nbt: '{variant:"minecraft:kebab"}'
    });
  `);
  assert.equal(result.dataOps[0].nbt, '{Book:{id:"minecraft:written_book",count:1},Page:0}');
  assert.equal(result.entityOps[0].nbt, '{variant:"minecraft:kebab"}');
  assert.equal(result.entityOps[0].facing, "north");
});

test("decor NBT size is capped with coordinates", () => {
  const result = run(`
    b.blockData([7, 8, 9], '${"x".repeat(9000)}');
  `);
  assert.ok(result.error);
  assert.match(result.error, /longer than 8192/);
});

test("packJobChunks sends a frame for decor-only jobs", () => {
  const chunks = packJobChunks(
    [],
    [{ x: 1, y: 2, z: 3, nbt: "{}" }],
    [{ type: "minecraft:armor_stand", x: 4, y: 5, z: 6, nbt: "{}" }],
  );
  assert.equal(chunks.length, 1);
  assert.deepEqual(chunks[0].ops, []);
  assert.equal(chunks[0].dataOps?.length, 1);
  assert.equal(chunks[0].entityOps?.length, 1);
});

test("packJobChunks rides decorations on the final block frame", () => {
  const ops = Array.from({ length: 5 }, (_, i) => ({
    x: i, y: 0, z: 0, block: "minecraft:stone",
  }));
  const chunks = packJobChunks(ops, [{ x: 0, y: 0, z: 0, nbt: "{}" }], [], 2);
  assert.equal(chunks.length, 3);
  assert.equal(chunks[0].dataOps, undefined);
  assert.equal(chunks[2].dataOps?.length, 1);
});
