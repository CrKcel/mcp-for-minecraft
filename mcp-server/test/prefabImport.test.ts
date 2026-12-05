import test from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { parsePrefabBuffer } from "../src/capabilities/build/prefab.js";
import { runBuildScriptInline } from "../src/capabilities/build/sandbox.js";
import type { Palette, PaletteEntry } from "../src/core/domain.js";

// Tiny NBT encoder helper for test fixtures
class NbtWriter {
  private chunks: Buffer[] = [];
  byte(v: number) { const b = Buffer.alloc(1); b.writeInt8(v); this.chunks.push(b); }
  ushort(v: number) { const b = Buffer.alloc(2); b.writeUInt16BE(v); this.chunks.push(b); }
  int(v: number) { const b = Buffer.alloc(4); b.writeInt32BE(v); this.chunks.push(b); }
  long(v: bigint) { const b = Buffer.alloc(8); b.writeBigInt64BE(v); this.chunks.push(b); }
  str(s: string) { const buf = Buffer.from(s, "utf8"); this.ushort(buf.length); this.chunks.push(buf); }
  tag(type: number, name: string) { this.byte(type); this.str(name); }
  end() { this.byte(0); }
  toBuffer() { return Buffer.concat(this.chunks); }
}

function buildVanillaNbt(): Buffer {
  const w = new NbtWriter();
  w.tag(10, "");
  // size: [2, 1, 1]
  w.tag(9, "size"); w.byte(3); w.int(3); w.int(2); w.int(1); w.int(1);
  // palette: [minecraft:stone, minecraft:oak_stairs[facing=north,half=bottom]]
  w.tag(9, "palette"); w.byte(10); w.int(2);
  w.tag(8, "Name"); w.str("minecraft:stone"); w.end();
  w.tag(8, "Name"); w.str("minecraft:oak_stairs");
  w.tag(10, "Properties");
  w.tag(8, "facing"); w.str("north");
  w.tag(8, "half"); w.str("bottom");
  w.end();
  w.end();
  // blocks: (0,0,0)=0, (1,0,0)=1
  w.tag(9, "blocks"); w.byte(10); w.int(2);
  w.tag(9, "pos"); w.byte(3); w.int(3); w.int(0); w.int(0); w.int(0);
  w.tag(3, "state"); w.int(0); w.end();
  w.tag(9, "pos"); w.byte(3); w.int(3); w.int(1); w.int(0); w.int(0);
  w.tag(3, "state"); w.int(1); w.end();
  w.end();
  return gzipSync(w.toBuffer());
}

function buildLitematic(): Buffer {
  const w = new NbtWriter();
  w.tag(10, "");
  w.tag(10, "Regions");
  w.tag(10, "Main");
  w.tag(10, "Position"); w.tag(3, "x"); w.int(0); w.tag(3, "y"); w.int(0); w.tag(3, "z"); w.int(0); w.end();
  w.tag(10, "Size"); w.tag(3, "x"); w.int(2); w.tag(3, "y"); w.int(1); w.tag(3, "z"); w.int(1); w.end();
  // Palette: 0=air, 1=oak_planks, 2=stone
  w.tag(9, "BlockStatePalette"); w.byte(10); w.int(3);
  w.tag(8, "Name"); w.str("minecraft:air"); w.end();
  w.tag(8, "Name"); w.str("minecraft:oak_planks"); w.end();
  w.tag(8, "Name"); w.str("minecraft:stone"); w.end();
  // 2 bits per entry: index 0 -> 1 (0b01), index 1 -> 2 (0b10) => packed = 0b1001 = 9n
  w.tag(12, "BlockStates"); w.int(1); w.long(9n);
  w.end(); // Main
  w.end(); // Regions
  w.end(); // root
  return gzipSync(w.toBuffer());
}

const bool = ["true", "false"];
const dirs = ["north", "east", "south", "west"];
const palette: Palette = {
  mc: "test",
  hash: "test",
  blocks: [
    { id: "minecraft:stone", hex: "#777777", category: "stone", tags: [], full: true },
    { id: "minecraft:cobblestone", hex: "#666666", category: "stone", tags: [], full: true },
    { id: "minecraft:oak_planks", hex: "#aa8855", category: "wood", tags: [], full: true },
    {
      id: "minecraft:oak_stairs",
      hex: "#aa8855",
      category: "wood",
      tags: [],
      full: false,
      props: { facing: dirs, half: ["top", "bottom"], shape: ["straight", "inner_left", "inner_right", "outer_left", "outer_right"], waterlogged: bool },
    },
  ] as PaletteEntry[],
  allBlocks: ["minecraft:stone", "minecraft:cobblestone", "minecraft:oak_planks", "minecraft:oak_stairs", "minecraft:air"],
};

const player = {
  x: 0, y: 64, z: 0, eyeY: 66, yaw: 0, pitch: 0,
  dimension: "minecraft:overworld", creative: true, opLevel: 2,
  strategy: "direct", reach: 5, inWorld: true,
};

test("parsePrefabBuffer parses vanilla .nbt and .litematic files", () => {
  const nbt = parsePrefabBuffer(buildVanillaNbt(), "hut.nbt");
  assert.deepEqual(nbt.size, [2, 1, 1]);
  assert.equal(nbt.cells.length, 2);
  assert.equal(nbt.blockTable[nbt.cells[0][3]], "minecraft:stone");
  assert.equal(nbt.blockTable[nbt.cells[1][3]], "minecraft:oak_stairs[facing=north,half=bottom]");

  const lit = parsePrefabBuffer(buildLitematic(), "bridge.litematic");
  assert.deepEqual(lit.size, [2, 1, 1]);
  assert.equal(lit.cells.length, 2);
  assert.equal(lit.blockTable[lit.cells[0][3]], "minecraft:oak_planks");
  assert.equal(lit.blockTable[lit.cells[1][3]], "minecraft:stone");
});

test("b.placePrefab places, rotates, and rethemes imported prefabs in sandbox", () => {
  const prefab = parsePrefabBuffer(buildVanillaNbt(), "hut.nbt");
  const result = runBuildScriptInline(
    `
    const list = b.prefabs();
    const placed = b.placePrefab('hut', [10, 64, 10], {
      rotate: 90,
      replace: { stone: 'cobblestone' },
    });
    b.meta({ list, placed });
    `,
    {
      player,
      palette,
      anchor: [0, 0, 0],
      prefabs: { hut: prefab },
      timeoutMs: 5000,
      maxOps: 200000,
    },
  );
  assert.equal(result.error, undefined);
  const meta = result.meta as { list: Array<{ name: string }>; placed: { placed: number } };
  assert.equal(meta.list.length, 1);
  assert.equal(meta.placed.placed, 2);
  const map = new Map(result.ops.map((o) => [`${o.x},${o.y},${o.z}`, o.block]));
  assert.equal(map.get("10,64,10"), "minecraft:cobblestone");
  // (1,0,0) rotated 90 deg CW around origin becomes (0,0,1), and north stair rotates to east
  assert.equal(map.get("10,64,11"), "minecraft:oak_stairs[facing=east,half=bottom,shape=straight]");
});
