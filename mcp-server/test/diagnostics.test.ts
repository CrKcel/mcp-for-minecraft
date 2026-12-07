import test from "node:test";
import assert from "node:assert/strict";
import { dryRunWarnings, playerOverlap, summarizeOps } from "../src/capabilities/build/diagnostics.js";
import type { PlayerState } from "../src/core/protocol.js";

const bbox = { minX: 0, minY: 64, minZ: 0, maxX: 10, maxY: 70, maxZ: 10 };

function player(x: number, y: number, z: number): PlayerState {
  return { inWorld: true, x, y, z };
}

test("player overlap is decided per op, not by the build bounding box", () => {
  // The player stands inside the bbox footprint but above every actual op.
  const above = playerOverlap(bbox, player(5, 70, 5), [{ x: 5, y: 64, z: 5, block: "minecraft:stone" }]);
  assert.equal(above.intersects, false);
  assert.equal(above.opsInBox, 0);

  const inside = playerOverlap(bbox, player(5, 64, 5), [{ x: 5, y: 64, z: 5, block: "minecraft:stone" }]);
  assert.equal(inside.intersects, true);
  assert.equal(inside.opsInBox, 1);

  const air = playerOverlap(bbox, player(5, 64, 5), [{ x: 5, y: 64, z: 5, block: "minecraft:air" }]);
  assert.equal(air.intersects, true);
  assert.equal(air.airOpsInBox, 1);
});

test("summarizeOps separates air and duplicate writes", () => {
  const summary = summarizeOps(
    [
      { x: 0, y: 0, z: 0, block: "minecraft:stone" },
      { x: 1, y: 0, z: 0, block: "minecraft:stone" },
      { x: 2, y: 0, z: 0, block: "minecraft:air" },
    ],
    1,
    0,
  );
  assert.equal(summary.blocks, 3);
  assert.equal(summary.nonAir, 2);
  assert.equal(summary.air, 1);
  assert.equal(summary.distinct, 2);
  assert.equal(summary.duplicateWrites, 1);
});

test("dryRunWarnings suppresses player overlap warnings when ignorePlayerOverlap is true", () => {
  const summary = summarizeOps([{ x: 5, y: 64, z: 5, block: "minecraft:air" }], 0, 0);
  const overlap = playerOverlap(bbox, player(5, 64, 5), [{ x: 5, y: 64, z: 5, block: "minecraft:air" }]);

  const survivalWarnings = dryRunWarnings(summary, overlap);
  assert.equal(survivalWarnings.length, 2);

  const creativeWarnings = dryRunWarnings(summary, overlap, { ignorePlayerOverlap: true });
  assert.deepEqual(creativeWarnings, []);
});
