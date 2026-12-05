import test from "node:test";
import assert from "node:assert/strict";
import { renderIsometric } from "../src/capabilities/build/preview/render.js";
import type { Op, Palette } from "../src/core/domain.js";

const palette: Palette = {
  mc: "test",
  hash: "test",
  blocks: [
    { id: "minecraft:stone", hex: "#7d7d7d", category: "stone", tags: [], full: true },
    { id: "minecraft:oak_planks", hex: "#a2824e", category: "wood", tags: [], full: true },
    { id: "minecraft:cobblestone", hex: "#6f6f6f", category: "stone", tags: [], full: true },
  ],
  allBlocks: ["minecraft:stone", "minecraft:oak_planks", "minecraft:cobblestone", "minecraft:air"],
};

test("renderIsometric diffMode classifies added, replaced, and removed blocks", () => {
  const beforeOps: Op[] = [
    { x: 0, y: 0, z: 0, block: "minecraft:stone" }, // will be replaced
    { x: 1, y: 0, z: 0, block: "minecraft:stone" }, // will be removed
    { x: 2, y: 0, z: 0, block: "minecraft:stone" }, // untouched context
  ];
  const ops: Op[] = [
    { x: 0, y: 0, z: 0, block: "minecraft:oak_planks" }, // replaced
    { x: 1, y: 0, z: 0, block: "minecraft:air" }, // removed
    { x: 0, y: 1, z: 0, block: "minecraft:cobblestone" }, // added
  ];

  const highlighted = renderIsometric(ops, palette, {
    size: 256,
    contextOps: beforeOps,
    diffMode: "highlight",
  });
  assert.deepEqual(highlighted.diff, { added: 1, replaced: 1, removed: 1 });
  assert.equal(highlighted.contextBlocks, 1);
  assert.equal(highlighted.visibleBlocks, 3); // 2 non-air ops + 1 removed ghost
  assert.ok(highlighted.png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])));

  const diffOnly = renderIsometric(ops, palette, {
    size: 256,
    contextOps: beforeOps,
    diffMode: "only",
  });
  assert.deepEqual(diffOnly.diff, { added: 1, replaced: 1, removed: 1 });
  assert.equal(diffOnly.contextBlocks, 0);
});

test("renderIsometric clip slices along specified axis", () => {
  const ops: Op[] = [];
  for (let y = 0; y <= 5; y++) {
    ops.push({ x: 0, y, z: 0, block: "minecraft:stone" });
  }
  const clipped = renderIsometric(ops, palette, {
    size: 256,
    clip: { axis: "y", min: 1, max: 2 },
  });
  assert.equal(clipped.visibleBlocks, 2);
});
