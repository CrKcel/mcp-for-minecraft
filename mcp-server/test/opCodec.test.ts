import test from "node:test";
import assert from "node:assert/strict";
import { packOps } from "../src/core/opCodec.js";

test("packs repeated blocks into a dictionary and integer arrays", () => {
  const packed = packOps([
    { x: 1, y: 2, z: 3, block: "minecraft:stone" },
    { x: 4, y: 5, z: 6, block: "minecraft:oak_planks" },
    { x: 7, y: 8, z: 9, block: "minecraft:stone" },
  ]);
  assert.deepEqual(packed.blockTable, ["minecraft:stone", "minecraft:oak_planks"]);
  assert.deepEqual(packed.ops, [
    [1, 2, 3, 0],
    [4, 5, 6, 1],
    [7, 8, 9, 0],
  ]);
  assert.ok(JSON.stringify(packed).length < JSON.stringify([
    { x: 1, y: 2, z: 3, block: "minecraft:stone" },
    { x: 4, y: 5, z: 6, block: "minecraft:oak_planks" },
    { x: 7, y: 8, z: 9, block: "minecraft:stone" },
  ]).length);
});

test("handles empty op lists", () => {
  assert.deepEqual(packOps([]), { blockTable: [], ops: [] });
});
