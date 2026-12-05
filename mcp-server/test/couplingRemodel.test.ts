import test from "node:test";
import assert from "node:assert/strict";
import { runBuildScriptInline } from "../src/capabilities/build/sandbox.js";
import type { Palette, PaletteEntry, WorldSample } from "../src/core/domain.js";

const bool = ["true", "false"];
const dirs = ["north", "east", "south", "west"];
const stairShapes = ["straight", "inner_left", "inner_right", "outer_left", "outer_right"];

const schemas: Record<string, Record<string, string[]>> = {
  "minecraft:oak_stairs": { facing: dirs, half: ["top", "bottom"], shape: stairShapes, waterlogged: bool },
  "minecraft:spruce_stairs": { facing: dirs, half: ["top", "bottom"], shape: stairShapes, waterlogged: bool },
  "minecraft:oak_slab": { type: ["top", "bottom", "double"], waterlogged: bool },
  "minecraft:spruce_slab": { type: ["top", "bottom", "double"], waterlogged: bool },
};

const ids = [
  "minecraft:oak_planks",
  "minecraft:spruce_planks",
  "minecraft:oak_stairs",
  "minecraft:spruce_stairs",
  "minecraft:oak_slab",
  "minecraft:spruce_slab",
  "minecraft:stone",
  "minecraft:stone_bricks",
  "minecraft:cobblestone",
  "minecraft:grass_block",
  "minecraft:glass_pane",
  "minecraft:oak_log",
  "minecraft:air",
];

const palette: Palette = {
  mc: "test",
  hash: "test",
  blocks: ids
    .filter((id) => id !== "minecraft:air")
    .map((id) => ({
      id,
      hex: "#888888",
      category: "other",
      tags: [],
      full: !id.includes("stairs") && !id.includes("slab") && !id.includes("pane"),
      ...(schemas[id] ? { props: schemas[id] } : {}),
    })) as PaletteEntry[],
  allBlocks: ids,
};

const player = {
  x: 0, y: 64, z: 0, eyeY: 66, yaw: 0, pitch: 0,
  dimension: "minecraft:overworld", creative: true, opLevel: 2,
  strategy: "direct", reach: 5, inWorld: true,
};

function run(script: string, world?: WorldSample) {
  return runBuildScriptInline(script, {
    player,
    palette,
    anchor: [0, 0, 0],
    timeoutMs: 5000,
    maxOps: 200000,
    world,
  });
}

test("b.foundation, b.onSurface and b.drapePath couple structures to heightfield", () => {
  const result = run(`
    const hf = b.heightfield({ from: [0, 0], to: [10, 10], baseY: 10 });
    hf.map((y, x) => 10 + Math.floor(x / 2));
    const fStats = b.foundation({
      from: [0, 0], to: [4, 4], y: 15,
      style: 'piers', spacing: 4, material: 'stone_bricks',
      heightfield: hf, embed: 1,
    });
    const placedPos = b.onSurface(2, 2, (pos, sy) => {
      b.set(pos, 'oak_log');
      return { y: pos.y, sy };
    }, { heightfield: hf });
    const pathStats = b.drapePath([[0, 8], [10, 8]], {
      width: 2, material: 'cobblestone', heightfield: hf, clearHeight: 2,
    });
    b.meta({ fStats, placedPos, pathStats });
  `);
  assert.equal(result.error, undefined);
  const meta = result.meta as {
    fStats: { placed: number };
    placedPos: { y: number; sy: number };
    pathStats: { placed: number };
  };
  assert.ok(meta.fStats.placed > 0);
  assert.equal(meta.placedPos.sy, 11);
  assert.equal(meta.placedPos.y, 12);
  assert.ok(meta.pathStats.placed >= 20);
  const map = new Map(result.ops.map((o) => [`${o.x},${o.y},${o.z}`, o.block]));
  // Corner pier at (0, _, 0) goes down from y=14 to y=9 (ground 10 - embed 1)
  assert.equal(map.get("0,14,0"), "minecraft:stone_bricks");
  assert.equal(map.get("0,9,0"), "minecraft:stone_bricks");
  // Interior (2, 14, 2) skipped in piers mode
  assert.equal(map.get("2,14,2"), undefined);
  // Path draped at x=6, z=8 should sit on y=13
  assert.equal(map.get("6,13,8"), "minecraft:cobblestone");
});

test("b.retheme preserves block states across material families and b.cutOpening cuts framed openings", () => {
  const world: WorldSample = {
    blocks: {
      from: [0, 0, 0],
      to: [6, 5, 2],
      blockTable: [
        "minecraft:oak_planks",
        "minecraft:oak_stairs[facing=east,half=top,shape=straight]",
        "minecraft:stone",
      ],
      cells: [
        [0, 0, 0, 0],
        [1, 0, 0, 1],
        // 5x4 stone wall at z=1
        ...[0, 1, 2, 3, 4, 5].flatMap((x) =>
          [0, 1, 2, 3, 4].map((y) => [x, y, 1, 2] as [number, number, number, number]),
        ),
      ],
    },
  };
  const result = run(
    `
    const rethemed = b.retheme([0, 0, 0], [2, 0, 0], {
      oak_planks: 'spruce_planks',
      oak_stairs: 'spruce_stairs',
    });
    const opening = b.cutOpening({
      at: [2, 1, 1], width: 2, height: 2, depth: 1, facing: 'south',
      frame: 'stone_bricks', sill: 'cobblestone', fill: 'air',
    });
    const selected = world.selectConnected([0, 0, 1], { mode: 'same' });
    b.meta({ rethemed, opening, selectedCount: selected.count });
    `,
    world,
  );
  assert.equal(result.error, undefined);
  const meta = result.meta as { rethemed: number; opening: { cleared: number; framed: number }; selectedCount: number };
  assert.equal(meta.rethemed, 2);
  assert.equal(meta.opening.cleared, 4);
  assert.ok(meta.opening.framed >= 6);
  assert.equal(meta.selectedCount, 30); // 6x5 stone wall in worldSample
  const map = new Map(result.ops.map((o) => [`${o.x},${o.y},${o.z}`, o.block]));
  assert.equal(map.get("0,0,0"), "minecraft:spruce_planks");
  assert.equal(map.get("1,0,0"), "minecraft:spruce_stairs[facing=east,half=top,shape=straight]");
  assert.equal(map.get("2,1,1"), "minecraft:air");
  assert.equal(map.get("2,0,1"), "minecraft:cobblestone"); // sill
  assert.equal(map.get("1,1,1"), "minecraft:stone_bricks"); // left frame
});
