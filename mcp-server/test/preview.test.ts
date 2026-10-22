import test from "node:test";
import assert from "node:assert/strict";
import {
  previewBlockAlpha,
  previewBlockBoxes,
  renderIsometric,
} from "../src/preview.js";
import type { Op, Palette } from "../src/types.js";

const palette: Palette = {
  mc: "test",
  hash: "test",
  blocks: [
    { id: "minecraft:stone", hex: "#888888", category: "other", tags: [] },
    { id: "minecraft:oak_planks", hex: "#b8945f", category: "planks", tags: [] },
  ],
  allBlocks: ["minecraft:air", "minecraft:stone", "minecraft:oak_planks"],
};

function cube(size: number): Op[] {
  const ops: Op[] = [];
  for (let x = 0; x < size; x++) {
    for (let y = 0; y < size; y++) {
      for (let z = 0; z < size; z++) {
        ops.push({ x, y, z, block: "minecraft:stone" });
      }
    }
  }
  return ops;
}

test("renders a valid PNG and culls enclosed blocks", () => {
  const result = renderIsometric(cube(3), palette, { size: 256 });
  assert.equal(result.png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(result.width, 256);
  assert.equal(result.height, 256);
  assert.equal(result.totalBlocks, 27);
  assert.equal(result.visibleBlocks, 26);
  assert.ok(result.png.length > 200);
});

test("renders back and top views", () => {
  const ops = cube(3);
  for (const view of ["back", "top"] as const) {
    const result = renderIsometric(ops, palette, { size: 256, view });
    assert.equal(result.png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.ok(result.png.length > 200);
  }
});

test("handles empty builds and air ops", () => {
  const result = renderIsometric(
    [
      { x: 0, y: 0, z: 0, block: "minecraft:air" },
      { x: 1, y: 0, z: 0, block: "minecraft:cave_air" },
    ],
    palette,
    { size: 128 },
  );
  assert.equal(result.totalBlocks, 0);
  assert.equal(result.visibleBlocks, 0);
  assert.equal(result.bbox, null);
  assert.equal(result.png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
});

test("block shapes distinguish slabs, stairs, panes and transparent blocks", () => {
  const slab = previewBlockBoxes("minecraft:oak_slab[type=bottom]");
  assert.equal(slab.length, 1);
  assert.equal(slab[0].y1, 0.5);
  const stairs = previewBlockBoxes("minecraft:oak_stairs[facing=north,half=bottom]");
  assert.equal(stairs.length, 2);
  assert.ok(stairs[1].z0 >= 0.5);
  const pane = previewBlockBoxes("minecraft:glass_pane[east=true,north=false,south=false,west=false]");
  assert.equal(pane.length, 1);
  assert.ok(pane[0].z1 - pane[0].z0 < 0.2);
  assert.ok(previewBlockAlpha("minecraft:glass_pane") < 1);
  assert.equal(previewBlockAlpha("minecraft:stone"), 1);
});

test("renders larger structures within the size limit", () => {
  const ops: Op[] = [];
  for (let x = 0; x < 32; x++) {
    for (let z = 0; z < 32; z++) {
      ops.push({ x, y: 0, z, block: x % 2 ? "minecraft:stone" : "minecraft:oak_planks" });
    }
  }
  const result = renderIsometric(ops, palette, { size: 512 });
  assert.equal(result.totalBlocks, 1024);
  assert.ok(result.visibleBlocks > 0);
  assert.ok(result.scale > 0);
  assert.ok(result.png.length > 1000);
});
