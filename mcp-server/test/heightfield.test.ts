import test from "node:test";
import assert from "node:assert/strict";
import { runBuildScriptInline } from "../src/capabilities/build/sandbox.js";
import type { Palette, PaletteEntry } from "../src/core/domain.js";

const ids = [
  "minecraft:grass_block",
  "minecraft:dirt",
  "minecraft:stone",
  "minecraft:snow_block",
  "minecraft:sand",
  "minecraft:water",
  "minecraft:air",
];

const palette: Palette = {
  mc: "test",
  hash: "test",
  blocks: ids.filter((id) => id !== "minecraft:air").map((id) => ({
    id,
    hex: "#888888",
    category: "other",
    tags: [],
    full: id !== "minecraft:water",
  })) as PaletteEntry[],
  allBlocks: ids,
};

const player = {
  x: 0, y: 64, z: 0, eyeY: 66, yaw: 0, pitch: 0,
  dimension: "minecraft:overworld", creative: true, opLevel: 2,
  strategy: "direct", reach: 5, inWorld: true,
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

test("heightfield chains raise, noise, terrace, path and geological layer painting", () => {
  const result = run(`
    const hf = b.heightfield({ from: [0, 0], to: [12, 12], baseY: 64 });
    hf.raise(12, { center: [6, 6], radius: 6 })
      .noise({ amplitude: 2, scale: 6, seed: 42 })
      .terrace({ step: 3, sharpness: 1 })
      .path([[0, 6], [12, 6]], { width: 2, bankWidth: 2, targetY: 60 });
    const stats = hf.apply({
      top: 'grass_block',
      sub: 'dirt',
      subDepth: 2,
      fill: 'stone',
      cliff: 'stone',
      cliffSlope: 1.5,
      snowY: 73,
      waterY: 62,
      baseDepth: 3,
    });
    b.meta({
      centerY: hf.heightAt(6, 6),
      pathY: hf.heightAt(2, 6),
      peakY: hf.heightAt(6, 3),
      stats,
    });
  `);
  assert.equal(result.error, undefined);
  const meta = result.meta as { centerY: number; pathY: number; peakY: number; stats: { columns: number; waterColumns: number } };
  assert.equal(meta.pathY, 60);
  assert.ok(meta.stats.columns > 0);
  assert.ok(meta.stats.waterColumns > 0);
  const blocks = new Map(result.ops.map((o) => [`${o.x},${o.y},${o.z}`, o.block]));
  // River channel at (2, 6) was lowered to 60 and filled with water up to 62
  assert.equal(blocks.get("2,61,6"), "minecraft:water");
  assert.equal(blocks.get("2,62,6"), "minecraft:water");
});

test("heightfield slope and aspect reflect terrain gradient", () => {
  const result = run(`
    const hf = b.heightfield({ from: [0, 0], to: [6, 6], baseY: 60 });
    hf.map((y, x) => 60 + x * 2);
    const s = hf.slope(3, 3);
    const a = hf.aspect(3, 3);
    hf.apply({ top: 'grass_block', cliff: 'stone', cliffSlope: 1.5, baseDepth: 2 });
    b.meta({ s, a });
  `);
  assert.equal(result.error, undefined);
  const meta = result.meta as { s: number; a: number };
  assert.ok(Math.abs(meta.s - 2) < 1e-6);
  assert.ok(meta.a !== null);
  // Slope is 2 >= cliffSlope 1.5, so surface should be stone
  const topBlock = result.ops.find((o) => o.x === 3 && o.y === 66 && o.z === 3);
  assert.equal(topBlock?.block, "minecraft:stone");
});
