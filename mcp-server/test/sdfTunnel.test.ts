import test from "node:test";
import assert from "node:assert/strict";
import { runBuildScriptInline } from "../src/capabilities/build/sandbox.js";
import type { Palette, PaletteEntry } from "../src/core/domain.js";

const ids = [
  "minecraft:stone",
  "minecraft:cobblestone",
  "minecraft:stone_bricks",
  "minecraft:lantern",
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
    full: id !== "minecraft:lantern",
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

test("b.sdf boolean primitives and noiseWarp voxelize an arched stone volume", () => {
  const result = run(`
    const a = b.sdf.sphere([0, 4, 0], 4);
    const c = b.sdf.sphere([4, 4, 0], 4);
    const merged = b.sdf.smoothUnion(a, c, 1.5);
    const cut = b.sdf.subtract(merged, b.sdf.box([-2, 0, -2], [6, 4, 2]));
    const warped = b.sdf.noiseWarp(cut, { amplitude: 0.4, scale: 6, seed: 7 });
    const count = b.sdf.sample(warped, [-5, 0, -5], [9, 9, 5], 'stone');
    b.meta({ count });
  `);
  assert.equal(result.error, undefined);
  const meta = result.meta as { count: number };
  assert.ok(meta.count > 50);
  // Cutout center at (2, 2, 0) should not be placed
  const centerCut = result.ops.find((o) => o.x === 2 && o.y === 2 && o.z === 0);
  assert.equal(centerCut, undefined);
  // Top arch at (2, 7, 0) should be stone
  const topArch = result.ops.find((o) => o.x === 2 && o.y === 7 && o.z === 0);
  assert.equal(topArch?.block, "minecraft:stone");
});

test("b.carveTunnel carves arched spline tunnel with lining, floor and lights", () => {
  const result = run(`
    const stats = b.carveTunnel({
      points: [[0, 10, 0], [8, 10, 2], [16, 12, 0]],
      radius: 2,
      height: 3,
      shape: 'arch',
      lining: 'stone_bricks',
      floor: 'cobblestone',
      lights: { block: 'lantern', interval: 6 },
    });
    b.meta(stats);
  `);
  assert.equal(result.error, undefined);
  const meta = result.meta as { carved: number; lined: number; floored: number; lights: number };
  assert.ok(meta.carved > 80);
  assert.ok(meta.lined > 50);
  assert.ok(meta.floored > 20);
  assert.ok(meta.lights >= 2);
  const map = new Map(result.ops.map((o) => [`${o.x},${o.y},${o.z}`, o.block]));
  // Tunnel center at start should be air
  assert.equal(map.get("0,10,0"), "minecraft:air");
  // Floor beneath start should be cobblestone
  assert.equal(map.get("0,9,0"), "minecraft:cobblestone");
});
