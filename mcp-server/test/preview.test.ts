import test from "node:test";
import assert from "node:assert/strict";
import { previewBlockAlpha, previewBlockBoxes, previewBlockTint } from "../src/capabilities/build/preview/geometry.js";
import { renderIsometric } from "../src/capabilities/build/preview/render.js";
import type { Op, Palette } from "../src/core/domain.js";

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

test("front, cardinal and custom-yaw previews report the used azimuth", () => {
  const ops = cube(2);
  const front = renderIsometric(ops, palette, { size: 256, view: "front" });
  assert.equal(front.view, "front");
  assert.equal(front.yawUsed, 0);
  const east = renderIsometric(ops, palette, { size: 256, view: "east" });
  assert.equal(east.yawUsed, 90);
  const custom = renderIsometric(ops, palette, { size: 256, view: "front", yaw: 135 });
  assert.equal(custom.yawUsed, 135);
  const top = renderIsometric(ops, palette, { size: 256, view: "top" });
  assert.equal(top.yawUsed, null);
  for (const result of [front, east, custom, top]) {
    assert.equal(result.png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  }
});

test("tinted blocks get a biome tint (leaves are not grey)", () => {
  assert.ok(previewBlockTint("minecraft:oak_leaves"));
  assert.ok(previewBlockTint("minecraft:azalea_leaves"));
  assert.equal(previewBlockTint("minecraft:stone"), null);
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
  assert.ok(stairs[1].z1 <= 0.5);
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

test("stairs expose corner and top-half geometry", () => {
  const straight = previewBlockBoxes("minecraft:oak_stairs[facing=north,half=bottom,shape=straight]");
  const inner = previewBlockBoxes("minecraft:oak_stairs[facing=north,half=bottom,shape=inner_left]");
  const outer = previewBlockBoxes("minecraft:oak_stairs[facing=north,half=bottom,shape=outer_left]");
  const top = previewBlockBoxes("minecraft:oak_stairs[facing=north,half=top,shape=straight]");
  assert.equal(straight.length, 2);
  assert.equal(inner.length, 3);
  assert.equal(outer.length, 2);
  assert.equal(top[0].y0, 0.5);
  assert.equal(top[1].y1, 0.5);
});

test("trapdoors, doors, fence gates and tall walls use sub-block geometry", () => {
  const closed = previewBlockBoxes(
    "minecraft:oak_trapdoor[facing=north,half=bottom,open=false]",
  );
  assert.equal(closed[0].z1 - closed[0].z0, 1);
  assert.equal(closed[0].y1 - closed[0].y0, 0.1875);
  const open = previewBlockBoxes(
    "minecraft:oak_trapdoor[facing=north,half=bottom,open=true]",
  );
  assert.equal(open[0].y1 - open[0].y0, 1);
  assert.equal(open[0].z1 - open[0].z0, 0.1875);
  const door = previewBlockBoxes(
    "minecraft:oak_door[facing=north,hinge=left,open=true,half=lower]",
  );
  assert.equal(door.length, 1);
  assert.ok(door[0].x1 - door[0].x0 <= 0.2);
  const gate = previewBlockBoxes(
    "minecraft:oak_fence_gate[facing=north,in_wall=false,open=true]",
  );
  assert.equal(gate.length, 2);
  const wall = previewBlockBoxes(
    "minecraft:stone_brick_wall[east=tall,north=none,south=none,up=false,west=none]",
  );
  assert.ok(wall.some((box) => box.y1 > 1));
});

test("preview focus limits rendered blocks while totalBlocks stays global", () => {
  const ops: Op[] = [];
  for (let x = 0; x < 4; x++) {
    ops.push({ x, y: 0, z: 0, block: "minecraft:stone" });
    ops.push({ x: x + 50, y: 0, z: 0, block: "minecraft:stone" });
  }
  const focused = renderIsometric(ops, palette, {
    size: 256,
    focus: { minX: 0, minY: 0, minZ: 0, maxX: 2, maxY: 2, maxZ: 2 },
  });
  assert.equal(focused.totalBlocks, 8);
  assert.ok(focused.visibleBlocks <= 3);
});

test("preview context adds dimmed existing blocks", () => {
  const ops: Op[] = [{ x: 0, y: 1, z: 0, block: "minecraft:oak_planks" }];
  const contextOps: Op[] = [
    { x: 1, y: 1, z: 0, block: "minecraft:stone" },
    { x: 2, y: 1, z: 0, block: "minecraft:stone" },
  ];
  const result = renderIsometric(ops, palette, { size: 256, contextOps });
  assert.equal(result.contextBlocks, 2);
  assert.ok(result.visibleBlocks >= 1);

  const cleared = renderIsometric(
    [{ x: 0, y: 1, z: 0, block: "minecraft:oak_planks" }, { x: 1, y: 1, z: 0, block: "minecraft:air" }],
    palette,
    { size: 256, contextOps: [{ x: 1, y: 1, z: 0, block: "minecraft:stone" }] },
  );
  assert.equal(cleared.contextBlocks, 0);
});

test("HTML preview uses sub-block boxes", async () => {
  const { writeHtmlPreview } = await import("../src/capabilities/build/htmlPreview.js");
  const { readFileSync, rmSync } = await import("node:fs");
  const ops: Op[] = [
    { x: 0, y: 0, z: 0, block: "minecraft:oak_stairs[facing=north,half=bottom,shape=inner_left]" },
    { x: 1, y: 0, z: 0, block: "minecraft:stone" },
  ];
  const result = writeHtmlPreview(ops, palette);
  assert.ok(result);
  assert.ok(result!.boxes > result!.blocks);
  const html = readFileSync(result!.path, "utf8");
  assert.match(html, /var BOXES = /);
  assert.match(html, /InstancedMesh/);
  rmSync(result!.path, { force: true });
});
