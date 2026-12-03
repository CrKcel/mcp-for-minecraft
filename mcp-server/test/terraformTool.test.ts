import test from "node:test";
import assert from "node:assert/strict";
import { runBuildScriptInline } from "../src/capabilities/build/sandbox.js";
import { buildTerraformScript, computeTerraformRegion } from "../src/capabilities/build/terraform.js";
import type { Palette, PaletteEntry, TerrainSample } from "../src/core/domain.js";

test("computeTerraformRegion normalizes corners and adds the blend margin", () => {
  const region = computeTerraformRegion([10, 20], [1, 5], 3, "flatten");
  assert.deepEqual(
    [region.x1, region.z1, region.x2, region.z2, region.width, region.depth],
    [1, 5, 10, 20, 10, 16],
  );
  assert.equal(region.margin, 3);
  assert.deepEqual([region.sampleX1, region.sampleZ1, region.sampleX2, region.sampleZ2], [-2, 2, 13, 23]);
  assert.equal(region.sampleColumns, 16 * 22);
});

test("computeTerraformRegion uses no margin for paint and clamps edgeBlend", () => {
  const paint = computeTerraformRegion([0, 0], [3, 3], 8, "paint");
  assert.equal(paint.margin, 0);
  assert.equal(paint.sampleColumns, 16);

  const clamped = computeTerraformRegion([100, 100], [103, 103], 999, "smooth");
  assert.equal(clamped.margin, 64);
});

test("computeTerraformRegion rejects areas above the sample cap", () => {
  assert.throws(
    () => computeTerraformRegion([0, 0], [299, 299], 0, "flatten"),
    /maximum is 65536/,
  );
  assert.throws(
    () => computeTerraformRegion([0, 0], [255, 255], 4, "flatten"),
    /maximum is 65536/,
  );
});

test("buildTerraformScript dispatches the operation and records stats", () => {
  const flatten = buildTerraformScript("flatten", {
    from: [0, 0],
    to: [3, 3],
    y: 64,
    layers: { top: "minecraft:grass_block" },
  });
  assert.match(flatten, /b\.terrain\.flatten\(/);
  assert.match(flatten, /b\.meta\(\{ terrain: __terrainStats }\);/);
  assert.doesNotMatch(flatten, /undefined/);

  const smooth = buildTerraformScript("smooth", { from: [0, 0], to: [1, 1], iterations: 2 });
  assert.match(smooth, /b\.terrain\.smooth\(/);

  const paint = buildTerraformScript("paint", {
    from: [0, 0],
    to: [1, 1],
    material: "minecraft:stone",
  });
  assert.match(paint, /b\.terrain\.paint\(/);
});

test("buildTerraformScript JSON-escapes user material strings", () => {
  const material = 'minecraft:stone"); throw new Error("injected"); //';
  const script = buildTerraformScript("paint", {
    from: [0, 0],
    to: [1, 1],
    material,
  });
  assert.ok(script.includes(JSON.stringify(material)));
  assert.equal(script.trim().split("\n").length, 2);
});

test("a generated flatten script runs through the sandbox and returns stats", () => {
  const stone = "minecraft:stone";
  const grass = "minecraft:grass_block";
  const air = "minecraft:air";
  const blocks: PaletteEntry[] = [stone, grass].map((id) => ({
    id,
    hex: "#888888",
    category: "other",
    tags: [],
    full: true,
  }));
  const palette: Palette = { mc: "test", hash: "test", blocks, allBlocks: [stone, grass, air] };
  const sample: TerrainSample = {
    from: [0, 0],
    to: [1, 1],
    step: 1,
    width: 2,
    depth: 2,
    groundY: [60, 60, 60, 60],
    topY: [60, 60, 60, 60],
    waterDepth: [0, 0, 0, 0],
    surface: [0, 0, 0, 0],
    blockTable: [stone],
    worldMinY: -64,
    worldMaxY: 319,
    coverage: { loadedSamples: 4, unloadedSamples: 0, emptyColumns: 0, noGroundColumns: 0 },
  };
  const script = buildTerraformScript("flatten", {
    from: [0, 0],
    to: [1, 1],
    y: 63,
    layers: { top: grass, filler: stone },
  });
  const result = runBuildScriptInline(script, {
    player: {
      x: 8, y: 100, z: 8, dimension: "minecraft:overworld", creative: true,
      opLevel: 2, strategy: "direct", reach: 5, inWorld: true,
    },
    palette,
    anchor: [0, 100, 0],
    world: { terrain: sample },
    timeoutMs: 5000,
    maxOps: 100_000,
  });
  assert.equal(result.error, undefined, result.error);
  const meta = result.meta as { terrain?: { operation: string; modified: number; filled: number } };
  assert.equal(meta.terrain?.operation, "flatten");
  assert.equal(meta.terrain?.modified, 4);
  assert.equal(meta.terrain?.filled, 12);
  assert.equal(result.ops.length, 12);
  assert.equal(result.ops.filter((op) => op.y === 63).every((op) => op.block === grass), true);
  assert.equal(result.ops.filter((op) => op.y < 63).every((op) => op.block === stone), true);
});
