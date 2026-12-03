import test from "node:test";
import assert from "node:assert/strict";
import {
  analyzeTerrain,
  findFlatSites,
  terrainIndex,
  terrainSampleFromResult,
  validateTerrainSample,
} from "../src/capabilities/build/terrain.js";
import type { TerrainSample } from "../src/core/domain.js";
import type { TerrainQueryResult } from "../src/core/protocol.js";

interface GridOptions {
  width: number;
  depth: number;
  step?: number;
  from?: [number, number];
  height: (x: number, z: number) => number | null;
  water?: (x: number, z: number) => number;
  clearance?: (x: number, z: number) => number;
  surface?: (x: number, z: number) => string;
  biome?: (x: number, z: number) => string | null;
}

function makeGrid(options: GridOptions): TerrainSample {
  const step = options.step ?? 1;
  const from = options.from ?? [0, 0];
  const width = options.width;
  const depth = options.depth;
  const size = width * depth;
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
        biomeIdx.push(null);
        continue;
      }
      const state = options.surface?.(x, z) ?? "minecraft:grass_block";
      let surfaceIndex = blockIds.get(state);
      if (surfaceIndex === undefined) {
        surfaceIndex = blockTable.length;
        blockTable.push(state);
        blockIds.set(state, surfaceIndex);
      }
      surface.push(surfaceIndex);
      const biome = options.biome?.(x, z) ?? "minecraft:plains";
      if (biome === null) {
        biomeIdx.push(null);
      } else {
        let biomeIndex = biomeIds.get(biome);
        if (biomeIndex === undefined) {
          biomeIndex = biomeTable.length;
          biomeTable.push(biome);
          biomeIds.set(biome, biomeIndex);
        }
        biomeIdx.push(biomeIndex);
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
    coverage: {
      loadedSamples: size - unloaded,
      unloadedSamples: unloaded,
      emptyColumns: 0,
      noGroundColumns: 0,
    },
  };
}

const flat = (width: number, depth: number, y = 64, step = 1): TerrainSample =>
  makeGrid({ width, depth, step, height: () => y });

test("flat terrain statistics", () => {
  const analysis = analyzeTerrain(flat(8, 8));
  assert.equal(analysis.coverage.samples, 64);
  assert.equal(analysis.coverage.usable, 64);
  assert.equal(analysis.coverage.loaded, 64);
  assert.equal(analysis.coverage.unloaded, 0);
  assert.equal(analysis.coverage.loadedRatio, 1);
  assert.equal(analysis.height.min, 64);
  assert.equal(analysis.height.max, 64);
  assert.equal(analysis.height.range, 0);
  assert.equal(analysis.height.mean, 64);
  assert.equal(analysis.height.median, 64);
  assert.deepEqual(analysis.height.histogram, [{ y: 64, count: 64 }]);
  assert.equal(analysis.slope.pairs, 112);
  assert.equal(analysis.slope.flatPairFraction, 1);
  assert.equal(analysis.slope.flatWindowFraction, 1);
  assert.equal(analysis.water.columns, 0);
  assert.equal(analysis.vegetation.columns, 0);
  assert.equal(analysis.surfaces.blocks[0].id, "minecraft:grass_block");
  assert.equal(analysis.surfaces.blocks[0].count, 64);
  assert.equal(analysis.warnings.length, 0);
});

test("ramp slope and height range", () => {
  const grid = makeGrid({
    width: 8,
    depth: 4,
    height: (x) => 64 + x,
  });
  const analysis = analyzeTerrain(grid, { flatTolerance: 0 });
  assert.equal(analysis.height.min, 64);
  assert.equal(analysis.height.max, 71);
  assert.equal(analysis.height.range, 7);
  assert.equal(analysis.slope.meanAbsDelta, 0.54);
  assert.equal(analysis.slope.maxDelta, 1);
  assert.equal(analysis.slope.meanSlopePerBlock, 0.54);
  assert.equal(analysis.slope.flatPairFraction, 0.46);
  assert.equal(analysis.slope.flatWindowFraction, 0);
  assert.ok(analysis.warnings.some((warning) => warning.code === "high_relief") === false);
});

test("spike raises max delta and threshold warnings", () => {
  const grid = makeGrid({
    width: 5,
    depth: 5,
    height: (x, z) => (x === 2 && z === 2 ? 70 : 64),
  });
  const analysis = analyzeTerrain(grid);
  assert.equal(analysis.height.range, 6);
  assert.equal(analysis.slope.maxDelta, 6);
  assert.ok(analysis.warnings.some((warning) => warning.code === "high_relief") === false);
});

test("water depth and vegetation clearance", () => {
  const grid = makeGrid({
    width: 4,
    depth: 4,
    height: () => 60,
    water: (x) => (x < 2 ? 3 : 0),
    clearance: (x) => (x >= 2 ? 5 : 0),
  });
  const analysis = analyzeTerrain(grid);
  assert.equal(analysis.water.columns, 8);
  assert.equal(analysis.water.maxDepth, 3);
  assert.equal(analysis.water.meanDepth, 3);
  assert.equal(analysis.water.deepColumns, 0);
  assert.equal(analysis.vegetation.columns, 8);
  assert.equal(analysis.vegetation.maxClearance, 5);
  assert.equal(analysis.vegetation.meanClearance, 5);
});

test("unloaded columns reduce coverage and warn", () => {
  const grid = makeGrid({
    width: 4,
    depth: 4,
    height: (x) => (x < 2 ? 64 : null),
  });
  const analysis = analyzeTerrain(grid);
  assert.equal(analysis.coverage.usable, 8);
  assert.equal(analysis.coverage.loaded, 8);
  assert.equal(analysis.coverage.unloaded, 8);
  assert.equal(analysis.coverage.loadedRatio, 0.5);
  assert.ok(analysis.warnings.some((warning) => warning.code === "unloaded_chunks"));
});

test("surface histogram strips block states and honors colors", () => {
  const grid = makeGrid({
    width: 2,
    depth: 2,
    height: () => 64,
    surface: (x) => (x === 0
      ? "minecraft:grass_block[snowy=false]"
      : "minecraft:sand"),
  });
  const colors = new Map([
    ["minecraft:sand", { hex: "#dbd3a0", category: "other" }],
  ]);
  const analysis = analyzeTerrain(grid, { surfaceColors: colors });
  const grass = analysis.surfaces.blocks.find((block) => block.id === "minecraft:grass_block");
  const sand = analysis.surfaces.blocks.find((block) => block.id === "minecraft:sand");
  assert.ok(grass);
  assert.ok(sand);
  assert.equal(grass.count, 2);
  assert.equal(sand.count, 2);
  assert.equal(sand.hex, "#dbd3a0");
  assert.equal(sand.category, "other");
});

test("biome histogram is optional", () => {
  const withBiomes = makeGrid({
    width: 2,
    depth: 2,
    height: () => 64,
    biome: (x) => (x === 0 ? "minecraft:plains" : "minecraft:forest"),
  });
  const analysis = analyzeTerrain(withBiomes);
  assert.ok(analysis.biomes);
  assert.equal(analysis.biomes.blocks.length, 2);
  assert.equal(analysis.biomes.blocks.find((biome) => biome.id === "minecraft:plains")?.count, 2);

  const withoutBiomes = analyzeTerrain(flat(2, 2));
  assert.equal(withoutBiomes.biomes, null);
});

test("step is folded into slope and flagged as coarse", () => {
  const grid = makeGrid({
    width: 4,
    depth: 2,
    step: 2,
    height: (x) => 64 + x / 2,
  });
  const analysis = analyzeTerrain(grid, { flatTolerance: 0 });
  assert.equal(analysis.coverage.step, 2);
  assert.equal(analysis.slope.meanAbsDelta, 0.6);
  assert.equal(analysis.slope.meanSlopePerBlock, 0.3);
  assert.ok(analysis.warnings.some((warning) => warning.code === "coarse_sampling"));
});

test("terrainIndex respects bounds and step alignment", () => {
  const grid = flat(3, 2, 64, 2);
  assert.equal(terrainIndex(grid, 0, 0), 0);
  assert.equal(terrainIndex(grid, 2, 0), 1);
  assert.equal(terrainIndex(grid, 0, 2), 3);
  assert.equal(terrainIndex(grid, 1, 0), -1);
  assert.equal(terrainIndex(grid, 6, 0), -1);
  assert.equal(terrainIndex(grid, -2, 0), -1);
});

test("terrainSampleFromResult validates shapes and keeps coverage", () => {
  const grid = flat(2, 2);
  const result = {
    ...grid,
    kind: "terrain",
    dimension: "minecraft:overworld",
    source: "server",
    authoritative: true,
    paused: false,
    windowActive: true,
    serverPaused: false,
    jobActive: false,
    jobId: null,
    jobDone: 0,
    jobTotal: 0,
    minY: -64,
    maxY: 319,
    loadedChunks: 1,
    unloadedChunks: 0,
    unloaded: [],
    sampledTo: [1, 1],
    requestedColumns: 4,
    samples: 4,
    maxSamples: 16384,
    maxScanDepth: 96,
    includeBiome: true,
    loadedSamples: 4,
    unloadedSamples: 0,
    emptyColumns: 0,
    noGroundColumns: 0,
    scanned: 4,
  } as TerrainQueryResult;
  const sample = terrainSampleFromResult(result);
  assert.equal(sample.width, 2);
  assert.equal(sample.coverage?.loadedSamples, 4);
  assert.throws(
    () => validateTerrainSample({ ...sample, groundY: [] }),
    /groundY/,
  );
});

test("flat site search finds a flat rectangle", () => {
  const grid = flat(32, 32);
  const sites = findFlatSites(grid, {
    width: 16,
    depth: 16,
    tolerance: 2,
    maxWater: 0,
    maxWaterDepth: 0,
    maxVegetation: 0,
    vegetationThreshold: 2,
    limit: 4,
    target: "median",
  });
  assert.ok(sites.length > 0);
  const first = sites[0];
  assert.equal(first.width, 16);
  assert.equal(first.depth, 16);
  assert.equal(first.groundY.min, 64);
  assert.equal(first.groundY.max, 64);
  assert.equal(first.suggestedGroundY, 64);
  assert.equal(first.buildBaseY, 65);
  assert.equal(first.estimatedFillBlocks, 0);
  assert.equal(first.estimatedCutBlocks, 0);
  assert.equal(first.approximate, false);
  assert.equal(first.scoreBreakdown.range, 0);
});

test("site search respects tolerance, water and vegetation limits", () => {
  const noisy = makeGrid({
    width: 16,
    depth: 16,
    height: (x, z) => 64 + ((x + z) % 2),
  });
  const options = {
    width: 8,
    depth: 8,
    tolerance: 0,
    maxWater: 0,
    maxWaterDepth: 0,
    maxVegetation: 0,
    vegetationThreshold: 2,
    limit: 4,
    target: "median" as const,
  };
  assert.equal(findFlatSites(noisy, options).length, 0);
  assert.ok(findFlatSites(noisy, { ...options, tolerance: 1 }).length > 0);

  const wet = makeGrid({
    width: 16,
    depth: 16,
    height: () => 64,
    water: (x) => (x < 8 ? 2 : 0),
  });
  assert.equal(findFlatSites(wet, { ...options, width: 16, depth: 16, tolerance: 0 }).length, 0);
  assert.ok(findFlatSites(wet, {
    ...options,
    width: 8,
    depth: 8,
    tolerance: 0,
    maxWater: 0.5,
    maxWaterDepth: 2,
  }).length > 0);

  const leafy = makeGrid({
    width: 16,
    depth: 16,
    height: () => 64,
    clearance: (x) => (x < 8 ? 4 : 0),
  });
  assert.equal(findFlatSites(leafy, { ...options, width: 16, depth: 16, tolerance: 0 }).length, 0);
  assert.ok(findFlatSites(leafy, {
    ...options,
    width: 8,
    depth: 8,
    tolerance: 0,
    maxVegetation: 0,
  }).length > 0);
});

test("unloaded cells invalidate sites", () => {
  const grid = makeGrid({
    width: 32,
    depth: 16,
    height: (x) => (x < 16 ? null : 64),
  });
  const sites = findFlatSites(grid, {
    width: 8,
    depth: 8,
    tolerance: 0,
    maxWater: 0,
    maxWaterDepth: 0,
    maxVegetation: 0,
    vegetationThreshold: 2,
    limit: 4,
    target: "median",
  });
  assert.ok(sites.length > 0);
  assert.ok(sites.every((site) => site.from[0] >= 16));
});

test("site search enforces non-overlap and deterministic order", () => {
  const grid = flat(64, 64);
  const sites = findFlatSites(grid, {
    width: 16,
    depth: 16,
    tolerance: 0,
    maxWater: 0,
    maxWaterDepth: 0,
    maxVegetation: 0,
    vegetationThreshold: 2,
    near: [0, 0],
    limit: 3,
    target: "median",
  });
  assert.equal(sites.length, 3);
  assert.deepEqual(sites[0].from, [0, 0]);
  for (let i = 0; i < sites.length; i++) {
    for (let j = i + 1; j < sites.length; j++) {
      const a = sites[i];
      const b = sites[j];
      const overlap = Math.max(0, Math.min(a.from[0] + a.width, b.from[0] + b.width) - Math.max(a.from[0], b.from[0]))
        * Math.max(0, Math.min(a.from[1] + a.depth, b.from[1] + b.depth) - Math.max(a.from[1], b.from[1]));
      assert.equal(overlap, 0);
    }
  }
});

test("site target changes suggested height and cut/fill", () => {
  const grid = makeGrid({
    width: 4,
    depth: 4,
    height: (x) => (x < 2 ? 64 : 66),
  });
  const base = {
    width: 4,
    depth: 4,
    tolerance: 2,
    maxWater: 1,
    maxWaterDepth: 0,
    maxVegetation: 1,
    vegetationThreshold: 2,
    limit: 1,
    target: "median" as const,
  };
  const min = findFlatSites(grid, { ...base, target: "min" })[0];
  const max = findFlatSites(grid, { ...base, target: "max" })[0];
  const mean = findFlatSites(grid, { ...base, target: "mean" })[0];
  assert.equal(min.suggestedGroundY, 64);
  assert.equal(max.suggestedGroundY, 66);
  assert.equal(mean.suggestedGroundY, 65);
  assert.equal(min.estimatedFillBlocks, 0);
  assert.ok(min.estimatedCutBlocks > 0);
  assert.ok(max.estimatedFillBlocks > 0);
  assert.equal(max.estimatedCutBlocks, 0);
});

test("step-sampled site search marks approximate and scales estimates", () => {
  const grid = makeGrid({
    width: 8,
    depth: 8,
    step: 2,
    height: (x, z) => (x === 0 && z === 0 ? 62 : 64),
  });
  const sites = findFlatSites(grid, {
    width: 16,
    depth: 16,
    tolerance: 4,
    maxWater: 0,
    maxWaterDepth: 0,
    maxVegetation: 0,
    vegetationThreshold: 2,
    limit: 1,
    target: "median",
  });
  assert.equal(sites.length, 1);
  assert.equal(sites[0].approximate, true);
  assert.equal(sites[0].cells[0], 8);
  assert.equal(sites[0].width, 16);
  assert.equal(sites[0].estimatedFillBlocks, 2 * 4);
  assert.equal(sites[0].estimatedCutBlocks, 0);
});

test("site window relief controls tolerance filtering", () => {
  const grid = makeGrid({
    width: 16,
    depth: 16,
    height: (x) => 64 + x,
  });
  const options = {
    width: 8,
    depth: 8,
    maxWater: 0,
    maxWaterDepth: 0,
    maxVegetation: 0,
    vegetationThreshold: 2,
    limit: 1,
    target: "median" as const,
  };
  assert.equal(findFlatSites(grid, { ...options, tolerance: 6 }).length, 0);
  const sites = findFlatSites(grid, { ...options, tolerance: 7 });
  assert.equal(sites.length, 1);
  assert.equal(sites[0].range, 7);
  assert.equal(sites[0].groundY.max - sites[0].groundY.min, 7);
});

test("site larger than the sampled grid returns no candidates", () => {
  const grid = flat(8, 8);
  const sites = findFlatSites(grid, {
    width: 16,
    depth: 16,
    tolerance: 2,
    maxWater: 0,
    maxWaterDepth: 0,
    maxVegetation: 0,
    vegetationThreshold: 2,
    limit: 4,
    target: "median",
  });
  assert.deepEqual(sites, []);
});
