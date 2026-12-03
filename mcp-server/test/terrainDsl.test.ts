import test from "node:test";
import assert from "node:assert/strict";
import { runBuildScriptInline } from "../src/capabilities/build/sandbox.js";
import type { Palette, PaletteEntry, TerrainSample } from "../src/core/domain.js";

const ids = [
  "minecraft:stone",
  "minecraft:dirt",
  "minecraft:grass_block",
  "minecraft:sand",
  "minecraft:oak_log",
  "minecraft:air",
];
const blocks: PaletteEntry[] = ids
  .filter((id) => id !== "minecraft:air")
  .map((id) => ({ id, hex: "#888888", category: "other", tags: [], full: true }));
const palette: Palette = { mc: "test", hash: "test", blocks, allBlocks: ids };

const player = {
  x: 8, y: 100, z: 8, eyeY: 102, yaw: 0, pitch: 0,
  dimension: "minecraft:overworld", creative: true, opLevel: 2,
  strategy: "direct", reach: 5, inWorld: true,
};

interface TerrainOptions {
  width: number;
  depth: number;
  step?: number;
  from?: [number, number];
  height: (x: number, z: number) => number | null;
  water?: (x: number, z: number) => number;
  clearance?: (x: number, z: number) => number;
  surface?: (x: number, z: number) => string;
  biome?: (x: number, z: number) => string;
  minY?: number;
  maxY?: number;
}

function makeTerrain(options: TerrainOptions): TerrainSample {
  const step = options.step ?? 1;
  const from = options.from ?? [0, 0];
  const width = options.width;
  const depth = options.depth;
  const groundY: Array<number | null> = [];
  const topY: Array<number | null> = [];
  const waterDepth: Array<number | null> = [];
  const surface: Array<number | null> = [];
  const blockTable: string[] = [];
  const blockIds = new Map<string, number>();
  const biomeIdx: Array<number | null> = [];
  const biomeTable: string[] = [];
  const biomeIds = new Map<string, number>();
  let unloaded = 0;

  for (let iz = 0; iz < depth; iz++) {
    for (let ix = 0; ix < width; ix++) {
      const x = from[0] + ix * step;
      const z = from[1] + iz * step;
      const ground = options.height(x, z);
      const water = ground === null ? 0 : (options.water?.(x, z) ?? 0);
      const clearance = ground === null ? 0 : (options.clearance?.(x, z) ?? 0);
      groundY.push(ground);
      waterDepth.push(ground === null ? null : water);
      topY.push(ground === null ? null : ground + water + clearance);
      if (ground === null) {
        unloaded++;
        surface.push(null);
      } else {
        const state = options.surface?.(x, z) ?? "minecraft:grass_block";
        let index = blockIds.get(state);
        if (index === undefined) {
          index = blockTable.length;
          blockTable.push(state);
          blockIds.set(state, index);
        }
        surface.push(index);
      }
      if (options.biome) {
        const biome = ground === null ? null : options.biome(x, z);
        if (biome === null) {
          biomeIdx.push(null);
        } else {
          let index = biomeIds.get(biome);
          if (index === undefined) {
            index = biomeTable.length;
            biomeTable.push(biome);
            biomeIds.set(biome, index);
          }
          biomeIdx.push(index);
        }
      }
    }
  }

  return {
    from,
    to: [from[0] + (width - 1) * step, from[1] + (depth - 1) * step],
    step,
    width,
    depth,
    groundY,
    topY,
    waterDepth,
    surface,
    blockTable,
    ...(options.biome ? { biomeIdx, biomeTable } : {}),
    worldMinY: options.minY ?? -64,
    worldMaxY: options.maxY ?? 319,
    coverage: {
      loadedSamples: width * depth - unloaded,
      unloadedSamples: unloaded,
      emptyColumns: 0,
      noGroundColumns: 0,
    },
  };
}

function run(script: string, terrain?: TerrainSample, maxOps = 200_000) {
  return runBuildScriptInline(script, {
    player,
    palette,
    anchor: [0, 0, 0],
    timeoutMs: 5000,
    maxOps,
    ...(terrain ? { world: { terrain } } : {}),
  });
}

function opAt(result: { ops: Array<{ x: number; y: number; z: number; block: string }> }, x: number, y: number, z: number) {
  return result.ops.find((op) => op.x === x && op.y === y && op.z === z);
}

test("terrain world accessors expose ground, surface, water, biome and topY", () => {
  const terrain = makeTerrain({
    width: 4,
    depth: 4,
    height: (x, z) => (x === 0 && z === 0 ? 60 : 64),
    water: (x) => (x === 1 ? 2 : 0),
    clearance: (x) => (x === 2 ? 3 : 0),
    surface: (x) => (x === 3 ? "minecraft:sand" : "minecraft:grass_block"),
    biome: (x) => (x < 2 ? "minecraft:plains" : "minecraft:forest"),
  });
  const result = run(`
    console.log(JSON.stringify({
      ground: world.groundY(0,0),
      outside: world.groundY(9,9),
      surface: world.surface(3,0),
      water: world.waterDepth(1,0),
      biome: world.biome(2,0),
      top: world.topY(2,0),
      height: world.height(2,0),
      loaded: world.terrainLoaded(0,0),
      terrain: world.terrain
    }));
  `, terrain);
  assert.equal(result.error, undefined, result.error);
  const payload = JSON.parse(result.logs[0]);
  assert.equal(payload.ground, 60);
  assert.equal(payload.outside, null);
  assert.equal(payload.surface, "minecraft:sand");
  assert.equal(payload.water, 2);
  assert.equal(payload.biome, "minecraft:forest");
  assert.equal(payload.top, 67);
  assert.equal(payload.height, 67);
  assert.equal(payload.loaded, true);
  assert.equal(payload.terrain.step, 1);
  assert.equal(payload.terrain.width, 4);
});

test("flatten raises and carves with layered materials", () => {
  const terrain = makeTerrain({
    width: 4,
    depth: 4,
    height: (x, z) => (x === 0 && z === 0 ? 60 : (x === 1 && z === 0 ? 66 : 64)),
  });
  const result = run(`
    console.log(JSON.stringify(b.terrain.flatten({
      from: [0,0], to: [3,3], y: 64,
      layers: {top:"minecraft:grass_block", filler:"minecraft:dirt", deep:"minecraft:stone"}
    })));
  `, terrain);
  assert.equal(result.error, undefined, result.error);
  const stats = JSON.parse(result.logs[0]);
  assert.equal(stats.operation, "flatten");
  assert.equal(stats.targetY, 64);
  assert.equal(stats.modified > 0, true);
  assert.equal(stats.filled, 4);
  assert.equal(stats.carved, 2);
  assert.equal(opAt(result, 0, 61, 0)?.block, "minecraft:dirt");
  assert.equal(opAt(result, 0, 64, 0)?.block, "minecraft:grass_block");
  assert.equal(opAt(result, 1, 65, 0)?.block, "minecraft:air");
  assert.equal(opAt(result, 1, 66, 0)?.block, "minecraft:air");
  assert.equal(opAt(result, 1, 64, 0)?.block, "minecraft:grass_block");
});

test("flatten without explicit layers reuses sampled surfaces", () => {
  const terrain = makeTerrain({
    width: 2,
    depth: 2,
    height: () => 60,
    surface: () => "minecraft:sand",
  });
  const result = run(`
    b.terrain.flatten({from:[0,0], to:[1,1], y:62});
  `, terrain);
  assert.equal(result.error, undefined, result.error);
  assert.equal(opAt(result, 0, 61, 0)?.block, "minecraft:sand");
  assert.equal(opAt(result, 0, 62, 0)?.block, "minecraft:sand");
});

test("flatten tolerance skips small changes", () => {
  const terrain = makeTerrain({
    width: 2,
    depth: 2,
    height: () => 65,
  });
  const result = run(`
    console.log(JSON.stringify(b.terrain.flatten({from:[0,0], to:[1,1], y:64, tolerance:1})));
  `, terrain);
  assert.equal(result.error, undefined, result.error);
  const stats = JSON.parse(result.logs[0]);
  assert.equal(result.ops.length, 0);
  assert.equal(stats.skipped.tolerance, 4);
});

test("edgeBlend fades the target outside the main region", () => {
  const terrain = makeTerrain({
    width: 8,
    depth: 8,
    height: () => 70,
  });
  const result = run(`
    console.log(JSON.stringify(b.terrain.flatten({
      from:[2,2], to:[3,3], y:64, edgeBlend:2
    })));
  `, terrain);
  assert.equal(result.error, undefined, result.error);
  const stats = JSON.parse(result.logs[0]);
  assert.ok(stats.blendColumns > 0);
  assert.equal(opAt(result, 2, 65, 2)?.block, "minecraft:air");
  assert.equal(opAt(result, 2, 70, 2)?.block, "minecraft:air");
  assert.equal(opAt(result, 2, 64, 2), undefined);
  assert.equal(opAt(result, 2, 70, 0)?.block, "minecraft:air");
  assert.equal(opAt(result, 2, 69, 0)?.block, "minecraft:air");
  assert.equal(opAt(result, 2, 68, 0), undefined, "blended target should be carved to natural-ish height");
  assert.equal(opAt(result, 6, 70, 2), undefined, "outside the blend ring must stay untouched");
});

test("clearAbove removes vegetation and reports taller columns", () => {
  const terrain = makeTerrain({
    width: 2,
    depth: 2,
    height: () => 64,
    clearance: () => 6,
  });
  const result = run(`
    console.log(JSON.stringify(b.terrain.flatten({
      from:[0,0], to:[1,1], y:64, clearAbove:4
    })));
  `, terrain);
  assert.equal(result.error, undefined, result.error);
  const stats = JSON.parse(result.logs[0]);
  assert.equal(stats.unclearedColumns, 4);
  assert.equal(opAt(result, 0, 68, 0)?.block, "minecraft:air");
  assert.equal(opAt(result, 0, 69, 0), undefined);
  assert.ok(stats.warnings.some((warning: string) => /vegetation/.test(warning)));
});

test("water columns are skipped by default and handled when allowed", () => {
  const terrain = makeTerrain({
    width: 2,
    depth: 2,
    height: () => 60,
    water: () => 2,
  });
  const skipped = run(`
    console.log(JSON.stringify(b.terrain.flatten({from:[0,0], to:[1,1], y:64})));
  `, terrain);
  assert.equal(skipped.error, undefined, skipped.error);
  assert.equal(skipped.ops.length, 0);
  assert.equal(JSON.parse(skipped.logs[0]).skipped.water, 4);

  const filled = run(`
    b.terrain.flatten({from:[0,0], to:[1,1], y:64, skipWater:false});
  `, terrain);
  assert.equal(filled.error, undefined, filled.error);
  assert.equal(opAt(filled, 0, 62, 0)?.block, "minecraft:grass_block");

  const belowSurface = run(`
    console.log(JSON.stringify(b.terrain.flatten({from:[0,0], to:[1,1], y:61, skipWater:false})));
  `, terrain);
  assert.equal(belowSurface.error, undefined, belowSurface.error);
  assert.equal(belowSurface.ops.length, 0);
  assert.equal(JSON.parse(belowSurface.logs[0]).skipped.water, 4);
});

test("smooth reduces a spike and leaves flat terrain untouched", () => {
  const spike = makeTerrain({
    width: 5,
    depth: 5,
    height: (x, z) => (x === 2 && z === 2 ? 70 : 64),
  });
  const result = run(`
    console.log(JSON.stringify(b.terrain.smooth({from:[0,0], to:[4,4]})));
  `, spike);
  assert.equal(result.error, undefined, result.error);
  const stats = JSON.parse(result.logs[0]);
  assert.equal(stats.operation, "smooth");
  assert.ok(stats.modified > 0);
  assert.equal(opAt(result, 2, 70, 2)?.block, "minecraft:air");

  const flat = makeTerrain({ width: 4, depth: 4, height: () => 64 });
  const flatResult = run(`
    console.log(JSON.stringify(b.terrain.smooth({from:[0,0], to:[3,3]})));
  `, flat);
  assert.equal(flatResult.error, undefined, flatResult.error);
  assert.equal(flatResult.ops.length, 0);
  assert.equal(JSON.parse(flatResult.logs[0]).modified, 0);
});

test("paint replaces the top layers without changing height", () => {
  const terrain = makeTerrain({
    width: 2,
    depth: 2,
    height: () => 64,
  });
  const result = run(`
    console.log(JSON.stringify(b.terrain.paint({
      from:[0,0], to:[1,1], material:"minecraft:stone", depth:2
    })));
  `, terrain);
  assert.equal(result.error, undefined, result.error);
  const stats = JSON.parse(result.logs[0]);
  assert.equal(stats.operation, "paint");
  assert.equal(stats.painted, 8);
  assert.equal(opAt(result, 0, 64, 0)?.block, "minecraft:stone");
  assert.equal(opAt(result, 0, 63, 0)?.block, "minecraft:stone");
  assert.equal(opAt(result, 0, 62, 0), undefined);

  const same = run(`
    console.log(JSON.stringify(b.terrain.paint({
      from:[0,0], to:[1,1], material:"minecraft:grass_block"
    })));
  `, terrain);
  assert.equal(same.error, undefined, same.error);
  assert.equal(same.ops.length, 0);
  assert.equal(JSON.parse(same.logs[0]).skipped.same, 4);
});

test("terrain helpers reject missing samples, coarse step, out-of-bounds and groups", () => {
  const noTerrain = run(`b.terrain.flatten({from:[0,0], to:[1,1], y:64});`);
  assert.match(noTerrain.error ?? "", /worldSample\.terrain/);

  const coarse = makeTerrain({ width: 4, depth: 4, step: 2, height: () => 64 });
  const coarseResult = run(`b.terrain.flatten({from:[0,0], to:[3,3], y:64});`, coarse);
  assert.match(coarseResult.error ?? "", /step 1/);

  const small = makeTerrain({ width: 2, depth: 2, height: () => 64 });
  const outside = run(`b.terrain.flatten({from:[0,0], to:[3,3], y:64});`, small);
  assert.match(outside.error ?? "", /outside the terrain sample/);

  const grouped = run(`b.group({at:[0,0,0]}, function () { b.terrain.flatten({from:[0,0], to:[1,1], y:64}); });`, small);
  assert.match(grouped.error ?? "", /b\.group/);

  const budget = run(`b.terrain.flatten({from:[0,0], to:[1,1], y:70, clearAbove:4});`, small, 8);
  assert.match(budget.error ?? "", /operation slots|would write/);
});

test("b.meta returns structured metadata", () => {
  const terrain = makeTerrain({ width: 2, depth: 2, height: () => 64 });
  const result = run(`
    const stats = b.terrain.flatten({from:[0,0], to:[1,1], y:64, layers:{top:"minecraft:stone"}});
    b.meta({terrain: stats, label: "site"});
  `, terrain);
  assert.equal(result.error, undefined, result.error);
  const meta = result.meta as { terrain?: { modified: number }; label?: string };
  assert.equal(meta.label, "site");
  assert.equal(meta.terrain?.modified, 4);
});

test("reversed from/to is normalized", () => {
  const terrain = makeTerrain({ width: 3, depth: 3, height: () => 60 });
  const result = run(`
    console.log(JSON.stringify(b.terrain.flatten({from:[2,2], to:[0,0], y:62})));
  `, terrain);
  assert.equal(result.error, undefined, result.error);
  assert.equal(opAt(result, 0, 62, 0)?.block, "minecraft:grass_block");
  assert.equal(JSON.parse(result.logs[0]).region.from[0], 0);
});
