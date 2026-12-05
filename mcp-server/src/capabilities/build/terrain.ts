import { baseBlockId } from "./blockSpec.js";
import type { TerrainSample } from "../../core/domain.js";
import type { TerrainQueryResult } from "../../core/protocol.js";

export interface TerrainWarning {
  code: string;
  message: string;
}

export interface TerrainAnalysisOptions {
  flatTolerance?: number;
  vegetationThreshold?: number;
  surfaceColors?: Map<string, { hex?: string; category?: string }>;
}

export interface TerrainAnalysis {
  coverage: {
    samples: number;
    usable: number;
    loaded: number;
    unloaded: number;
    empty: number;
    noGround: number;
    loadedRatio: number;
    usableRatio: number;
    step: number;
  };
  height: {
    min: number | null;
    max: number | null;
    range: number | null;
    mean: number | null;
    median: number | null;
    histogram: Array<{ y: number; count: number }>;
  };
  slope: {
    meanAbsDelta: number;
    maxDelta: number;
    meanSlopePerBlock: number;
    maxSlopePerBlock: number;
    flatPairFraction: number;
    flatWindowFraction: number;
    flatTolerance: number;
    pairs: number;
    windows: number;
  };
  water: {
    columns: number;
    fraction: number;
    meanDepth: number;
    maxDepth: number;
    deepColumns: number;
  };
  vegetation: {
    columns: number;
    fraction: number;
    meanClearance: number;
    maxClearance: number;
    heavyColumns: number;
    threshold: number;
  };
  surfaces: {
    blocks: Array<{
      id: string;
      count: number;
      fraction: number;
      hex?: string;
      category?: string;
    }>;
    distinct: number;
  };
  biomes: {
    blocks: Array<{ id: string; count: number; fraction: number }>;
    distinct: number;
  } | null;
  warnings: TerrainWarning[];
}

export interface FlatSiteOptions {
  width: number;
  depth: number;
  tolerance: number;
  maxWater: number;
  maxWaterDepth: number;
  maxVegetation: number;
  vegetationThreshold: number;
  near?: [number, number];
  limit: number;
  target: "mean" | "median" | "min" | "max";
}

export interface FlatSite {
  from: [number, number];
  to: [number, number];
  width: number;
  depth: number;
  requestedWidth: number;
  requestedDepth: number;
  cells: [number, number];
  approximate: boolean;
  groundY: { min: number; max: number; mean: number; median: number };
  suggestedGroundY: number;
  buildBaseY: number;
  range: number;
  water: { columns: number; fraction: number; meanDepth: number; maxDepth: number };
  vegetation: { columns: number; fraction: number; meanClearance: number; maxClearance: number };
  surfaces: Array<{ id: string; count: number; fraction: number }>;
  estimatedFillBlocks: number;
  estimatedCutBlocks: number;
  score: number;
  scoreBreakdown: {
    range: number;
    water: number;
    vegetation: number;
    distance: number;
    deviation: number;
  };
  distance: number;
}

const round2 = (value: number): number => Math.round(value * 100) / 100;

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function validateTerrainSample(value: unknown): asserts value is TerrainSample {
  if (!value || typeof value !== "object") {
    throw new Error("terrain sample must be an object");
  }
  const sample = value as Partial<TerrainSample>;
  if (!Array.isArray(sample.from) || sample.from.length !== 2
      || !Array.isArray(sample.to) || sample.to.length !== 2) {
    throw new Error("terrain sample must have from/to [x,z]");
  }
  const step = sample.step;
  if (typeof step !== "number" || !Number.isInteger(step) || step < 1) {
    throw new Error("terrain sample step must be a positive integer");
  }
  const width = sample.width;
  const depth = sample.depth;
  if (typeof width !== "number" || !Number.isInteger(width) || width < 1
      || typeof depth !== "number" || !Number.isInteger(depth) || depth < 1) {
    throw new Error("terrain sample width/depth must be positive integers");
  }
  const size = width * depth;
  for (const key of ["groundY", "topY", "waterDepth", "surface"] as const) {
    const array = sample[key];
    if (!Array.isArray(array) || array.length !== size) {
      throw new Error(`terrain sample ${key} must contain ${size} entries`);
    }
  }
  if (!Array.isArray(sample.blockTable) || !sample.blockTable.every((entry) => typeof entry === "string")) {
    throw new Error("terrain sample blockTable must be a string array");
  }
  if (sample.biomeIdx !== undefined) {
    if (!Array.isArray(sample.biomeIdx) || sample.biomeIdx.length !== size) {
      throw new Error(`terrain sample biomeIdx must contain ${size} entries`);
    }
    if (!Array.isArray(sample.biomeTable) || !sample.biomeTable.every((entry) => typeof entry === "string")) {
      throw new Error("terrain sample biomeTable must be a string array");
    }
  }
}

export function terrainSampleFromResult(result: TerrainQueryResult): TerrainSample {
  const sample: TerrainSample = {
    from: result.from,
    to: result.to,
    step: result.step,
    width: result.width,
    depth: result.depth,
    sampledTo: result.sampledTo,
    groundY: result.groundY,
    topY: result.topY,
    waterDepth: result.waterDepth,
    surface: result.surface,
    blockTable: result.blockTable,
    ...(result.biomeIdx ? { biomeIdx: result.biomeIdx } : {}),
    ...(result.biomeTable ? { biomeTable: result.biomeTable } : {}),
    ...(result.layers ? { layers: result.layers } : {}),
    worldMinY: result.minY,
    worldMaxY: result.maxY,
    coverage: {
      loadedSamples: result.loadedSamples,
      unloadedSamples: result.unloadedSamples,
      emptyColumns: result.emptyColumns,
      noGroundColumns: result.noGroundColumns,
    },
  };
  validateTerrainSample(sample);
  return sample;
}

/** Median of an ascending-sorted array; null when empty. Shared by terrain analysis and terraform target selection. */
export function sortedMedian(values: number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  const middle = Math.floor(values.length / 2);
  return values.length % 2 === 1
    ? values[middle]
    : (values[middle - 1] + values[middle]) / 2;
}

export function terrainIndex(sample: TerrainSample, x: number, z: number): number {  const dx = x - sample.from[0];
  const dz = z - sample.from[1];
  if (dx < 0 || dz < 0 || dx % sample.step !== 0 || dz % sample.step !== 0) {
    return -1;
  }
  const ix = dx / sample.step;
  const iz = dz / sample.step;
  if (ix >= sample.width || iz >= sample.depth) {
    return -1;
  }
  return iz * sample.width + ix;
}

export function analyzeTerrain(
  sample: TerrainSample,
  options: TerrainAnalysisOptions = {},
): TerrainAnalysis {
  const flatTolerance = options.flatTolerance ?? 1;
  const vegetationThreshold = options.vegetationThreshold ?? 2;
  const { width, depth } = sample;
  const size = width * depth;
  const heights: number[] = [];
  let usable = 0;
  let covered = 0;
  let noGroundCount = 0;
  let waterColumns = 0;
  let waterDepthTotal = 0;
  let maxWaterDepth = 0;
  let deepColumns = 0;
  let vegetationColumns = 0;
  let vegetationClearanceTotal = 0;
  let maxClearance = 0;
  let heavyColumns = 0;
  const surfaceCounts = new Map<string, number>();
  const biomeCounts = new Map<string, number>();

  for (let i = 0; i < size; i++) {
    const ground = sample.groundY[i];
    const top = sample.topY[i];
    const depthValue = sample.waterDepth[i];
    if (isNumber(ground)) {
      usable++;
      covered++;
      heights.push(ground);

      const water = isNumber(depthValue) ? Math.max(0, depthValue) : 0;
      if (water > 0) {
        waterColumns++;
        waterDepthTotal += water;
        maxWaterDepth = Math.max(maxWaterDepth, water);
        if (water >= 4) {
          deepColumns++;
        }
      }

      const clearance = isNumber(top)
        ? Math.max(0, top - ground - water)
        : 0;
      maxClearance = Math.max(maxClearance, clearance);
      if (clearance > vegetationThreshold) {
        vegetationColumns++;
        vegetationClearanceTotal += clearance;
      }
      if (clearance >= 8) {
        heavyColumns++;
      }

      const surfaceIndex = sample.surface[i];
      if (isNumber(surfaceIndex)) {
        const state = sample.blockTable[surfaceIndex];
        if (state) {
          const id = baseBlockId(state);
          surfaceCounts.set(id, (surfaceCounts.get(id) ?? 0) + 1);
        }
      }

      if (sample.biomeIdx && sample.biomeTable) {
        const biomeIndex = sample.biomeIdx[i];
        if (isNumber(biomeIndex)) {
          const biome = sample.biomeTable[biomeIndex];
          if (biome) {
            biomeCounts.set(biome, (biomeCounts.get(biome) ?? 0) + 1);
          }
        }
      }
    } else if (isNumber(top)) {
      covered++;
      noGroundCount++;
    }
  }

  const coverageMeta = sample.coverage;
  const loaded = coverageMeta ? coverageMeta.loadedSamples : covered;
  const unloaded = coverageMeta ? coverageMeta.unloadedSamples : Math.max(0, size - covered);
  // `covered` already includes the noGround columns (counted above), so the
  // fallback must not subtract noGroundCount a second time.
  const empty = coverageMeta ? coverageMeta.emptyColumns : 0;
  const noGround = coverageMeta ? coverageMeta.noGroundColumns : noGroundCount;

  heights.sort((a, b) => a - b);
  const histogram = new Map<number, number>();
  for (const height of heights) {
    histogram.set(height, (histogram.get(height) ?? 0) + 1);
  }
  const histogramEntries = [...histogram.entries()]
    .map(([y, count]) => ({ y, count }))
    .sort((a, b) => a.y - b.y);
  const medianValue = sortedMedian(heights);
  const heightMin = heights.length ? heights[0] : null;
  const heightMax = heights.length ? heights[heights.length - 1] : null;
  const heightMean = heights.length
    ? heights.reduce((sum, value) => sum + value, 0) / heights.length
    : null;
  const heightRange = heightMin === null || heightMax === null ? null : heightMax - heightMin;

  let pairs = 0;
  let flatPairs = 0;
  let deltaTotal = 0;
  let maxDelta = 0;
  let slopeTotal = 0;
  let maxSlope = 0;
  for (let iz = 0; iz < depth; iz++) {
    for (let ix = 0; ix < width; ix++) {
      const index = iz * width + ix;
      const ground = sample.groundY[index];
      if (!isNumber(ground)) {
        continue;
      }
      if (ix + 1 < width) {
        const neighbor = sample.groundY[index + 1];
        if (isNumber(neighbor)) {
          const delta = Math.abs(ground - neighbor);
          pairs++;
          if (delta <= flatTolerance) {
            flatPairs++;
          }
          deltaTotal += delta;
          maxDelta = Math.max(maxDelta, delta);
          slopeTotal += delta / sample.step;
          maxSlope = Math.max(maxSlope, delta / sample.step);
        }
      }
      if (iz + 1 < depth) {
        const neighbor = sample.groundY[index + width];
        if (isNumber(neighbor)) {
          const delta = Math.abs(ground - neighbor);
          pairs++;
          if (delta <= flatTolerance) {
            flatPairs++;
          }
          deltaTotal += delta;
          maxDelta = Math.max(maxDelta, delta);
          slopeTotal += delta / sample.step;
          maxSlope = Math.max(maxSlope, delta / sample.step);
        }
      }
    }
  }

  let windows = 0;
  let flatWindows = 0;
  if (width >= 3 && depth >= 3) {
    for (let iz = 1; iz < depth - 1; iz++) {
      for (let ix = 1; ix < width - 1; ix++) {
        let min = Infinity;
        let max = -Infinity;
        let complete = true;
        for (let dz = -1; dz <= 1 && complete; dz++) {
          for (let dx = -1; dx <= 1; dx++) {
            const value = sample.groundY[(iz + dz) * width + (ix + dx)];
            if (!isNumber(value)) {
              complete = false;
              break;
            }
            min = Math.min(min, value);
            max = Math.max(max, value);
          }
        }
        if (complete) {
          windows++;
          if (max - min <= flatTolerance) {
            flatWindows++;
          }
        }
      }
    }
  }

  const surfaceTotal = [...surfaceCounts.values()].reduce((sum, value) => sum + value, 0);
  const surfaceBlocks = [...surfaceCounts.entries()]
    .map(([id, count]) => {
      const color = options.surfaceColors?.get(id);
      return {
        id,
        count,
        fraction: round2(surfaceTotal ? count / surfaceTotal : 0),
        ...(color?.hex ? { hex: color.hex } : {}),
        ...(color?.category ? { category: color.category } : {}),
      };
    })
    .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
    .slice(0, 20);
  const biomeTotal = [...biomeCounts.values()].reduce((sum, value) => sum + value, 0);
  const biomeBlocks = [...biomeCounts.entries()]
    .map(([id, count]) => ({
      id,
      count,
      fraction: round2(biomeTotal ? count / biomeTotal : 0),
    }))
    .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
    .slice(0, 10);

  const waterFraction = usable ? waterColumns / usable : 0;
  const vegetationFraction = usable ? vegetationColumns / usable : 0;
  const warnings: TerrainWarning[] = [];
  if (sample.step > 1) {
    warnings.push({
      code: "coarse_sampling",
      message: `Sampled every ${sample.step} blocks; pits and ledges smaller than ${sample.step} blocks may be missed.`,
    });
  }
  if (unloaded > 0) {
    warnings.push({
      code: "unloaded_chunks",
      message: `${unloaded} sampled column(s) were in unloaded chunks and were skipped.`,
    });
  }
  if (size > 0 && loaded / size < 0.5) {
    warnings.push({
      code: "low_coverage",
      message: "Less than half of the requested area is loaded; results may not represent the region.",
    });
  }
  if (noGround > 0) {
    warnings.push({
      code: "no_ground",
      message: `${noGround} column(s) had no solid ground within the scan depth.`,
    });
  }
  if (waterFraction > 0.25) {
    warnings.push({
      code: "water_heavy",
      message: `${Math.round(waterFraction * 100)}% of usable columns are water.`,
    });
  }
  if (vegetationFraction > 0.5) {
    warnings.push({
      code: "vegetation_heavy",
      message: `${Math.round(vegetationFraction * 100)}% of usable columns have tall vegetation.`,
    });
  }
  if (heightRange !== null && heightRange > 16) {
    warnings.push({
      code: "high_relief",
      message: `Ground height range is ${heightRange} blocks; expect significant cut and fill.`,
    });
  }
  if (usable === 0) {
    warnings.push({
      code: "no_data",
      message: "No usable ground columns were returned.",
    });
  }

  return {
    coverage: {
      samples: size,
      usable,
      loaded,
      unloaded,
      empty,
      noGround,
      loadedRatio: round2(size ? loaded / size : 0),
      usableRatio: round2(size ? usable / size : 0),
      step: sample.step,
    },
    height: {
      min: heightMin,
      max: heightMax,
      range: heightRange,
      mean: heightMean === null ? null : round2(heightMean),
      median: medianValue === null ? null : round2(medianValue),
      histogram: histogramEntries,
    },
    slope: {
      meanAbsDelta: round2(pairs ? deltaTotal / pairs : 0),
      maxDelta,
      meanSlopePerBlock: round2(pairs ? slopeTotal / pairs : 0),
      maxSlopePerBlock: round2(maxSlope),
      flatPairFraction: round2(pairs ? flatPairs / pairs : 0),
      flatWindowFraction: round2(windows ? flatWindows / windows : 0),
      flatTolerance,
      pairs,
      windows,
    },
    water: {
      columns: waterColumns,
      fraction: round2(waterFraction),
      meanDepth: round2(waterColumns ? waterDepthTotal / waterColumns : 0),
      maxDepth: round2(maxWaterDepth),
      deepColumns,
    },
    vegetation: {
      columns: vegetationColumns,
      fraction: round2(vegetationFraction),
      meanClearance: round2(vegetationColumns ? vegetationClearanceTotal / vegetationColumns : 0),
      maxClearance: round2(maxClearance),
      heavyColumns,
      threshold: vegetationThreshold,
    },
    surfaces: {
      blocks: surfaceBlocks,
      distinct: surfaceCounts.size,
    },
    biomes: sample.biomeIdx && sample.biomeTable
      ? { blocks: biomeBlocks, distinct: biomeCounts.size }
      : null,
    warnings,
  };
}

function prefix2D(values: Float64Array, width: number, depth: number): Float64Array {
  const stride = width + 1;
  const prefix = new Float64Array(stride * (depth + 1));
  for (let z = 0; z < depth; z++) {
    let rowSum = 0;
    for (let x = 0; x < width; x++) {
      rowSum += values[z * width + x];
      prefix[(z + 1) * stride + (x + 1)] =
        prefix[z * stride + (x + 1)] + rowSum;
    }
  }
  return prefix;
}

function rectSum(
  prefix: Float64Array,
  stride: number,
  x0: number,
  z0: number,
  x1: number,
  z1: number,
): number {
  return prefix[(z1 + 1) * stride + (x1 + 1)]
    - prefix[z0 * stride + (x1 + 1)]
    - prefix[(z1 + 1) * stride + x0]
    + prefix[z0 * stride + x0];
}

function windowMinMax(
  source: Float64Array,
  width: number,
  depth: number,
  windowW: number,
  windowH: number,
): { min: Float64Array; max: Float64Array; width: number; depth: number } {
  const outW = width - windowW + 1;
  const outH = depth - windowH + 1;
  if (outW <= 0 || outH <= 0) {
    return { min: new Float64Array(0), max: new Float64Array(0), width: 0, depth: 0 };
  }

  const horizontalMin = new Float64Array(depth * outW);
  const horizontalMax = new Float64Array(depth * outW);
  const minDeque: number[] = [];
  const maxDeque: number[] = [];
  for (let z = 0; z < depth; z++) {
    minDeque.length = 0;
    maxDeque.length = 0;
    let minHead = 0;
    let maxHead = 0;
    for (let x = 0; x < width; x++) {
      const value = source[z * width + x];
      while (minDeque.length > minHead && source[z * width + minDeque[minDeque.length - 1]] >= value) {
        minDeque.pop();
      }
      minDeque.push(x);
      while (minDeque.length > minHead && minDeque[minHead] <= x - windowW) {
        minHead++;
      }
      while (maxDeque.length > maxHead && source[z * width + maxDeque[maxDeque.length - 1]] <= value) {
        maxDeque.pop();
      }
      maxDeque.push(x);
      while (maxHead < maxDeque.length && maxDeque[maxHead] <= x - windowW) {
        maxHead++;
      }
      if (x >= windowW - 1) {
        horizontalMin[z * outW + (x - windowW + 1)] = source[z * width + minDeque[minHead]];
        horizontalMax[z * outW + (x - windowW + 1)] = source[z * width + maxDeque[maxHead]];
      }
    }
  }

  const min = new Float64Array(outW * outH);
  const max = new Float64Array(outW * outH);
  minDeque.length = 0;
  maxDeque.length = 0;
  for (let x = 0; x < outW; x++) {
    minDeque.length = 0;
    maxDeque.length = 0;
    let minHead = 0;
    let maxHead = 0;
    for (let z = 0; z < depth; z++) {
      const minValue = horizontalMin[z * outW + x];
      const maxValue = horizontalMax[z * outW + x];
      while (minDeque.length > minHead
          && horizontalMin[minDeque[minDeque.length - 1] * outW + x] >= minValue) {
        minDeque.pop();
      }
      minDeque.push(z);
      while (minHead < minDeque.length && minDeque[minHead] <= z - windowH) {
        minHead++;
      }
      while (maxDeque.length > maxHead
          && horizontalMax[maxDeque[maxDeque.length - 1] * outW + x] <= maxValue) {
        maxDeque.pop();
      }
      maxDeque.push(z);
      while (maxHead < maxDeque.length && maxDeque[maxHead] <= z - windowH) {
        maxHead++;
      }
      if (z >= windowH - 1) {
        const index = (z - windowH + 1) * outW + x;
        min[index] = horizontalMin[minDeque[minHead] * outW + x];
        max[index] = horizontalMax[maxDeque[maxHead] * outW + x];
      }
    }
  }
  return { min, max, width: outW, depth: outH };
}

interface Candidate {
  ix: number;
  iz: number;
  range: number;
  min: number;
  max: number;
  waterFraction: number;
  vegetationFraction: number;
  maxWaterDepth: number;
  distance: number;
  meanHeight: number;
  cheapScore: number;
}

export function findFlatSites(sample: TerrainSample, options: FlatSiteOptions): FlatSite[] {
  const width = sample.width;
  const depth = sample.depth;
  const step = sample.step;
  const cellsW = Math.ceil(options.width / step);
  const cellsD = Math.ceil(options.depth / step);
  if (options.limit <= 0 || cellsW > width || cellsD > depth) {
    return [];
  }
  const cells = cellsW * cellsD;
  const size = width * depth;
  const height = new Float64Array(size);
  const minSource = new Float64Array(size);
  const maxSource = new Float64Array(size);
  const loaded = new Float64Array(size);
  const water = new Float64Array(size);
  const waterDepth = new Float64Array(size);
  const vegetation = new Float64Array(size);
  for (let i = 0; i < size; i++) {
    const ground = sample.groundY[i];
    if (isNumber(ground)) {
      height[i] = ground;
      minSource[i] = ground;
      maxSource[i] = ground;
      loaded[i] = 1;
    } else {
      minSource[i] = Infinity;
      maxSource[i] = -Infinity;
    }
    const waterValue = sample.waterDepth[i];
    if (isNumber(waterValue) && waterValue > 0) {
      water[i] = 1;
      waterDepth[i] = waterValue;
    }
    const top = sample.topY[i];
    if (isNumber(ground) && isNumber(top)) {
      const clearance = Math.max(0, top - ground - (isNumber(waterValue) ? Math.max(0, waterValue) : 0));
      if (clearance > options.vegetationThreshold) {
        vegetation[i] = 1;
      }
    }
  }

  const stride = width + 1;
  const loadedPrefix = prefix2D(loaded, width, depth);
  const heightPrefix = prefix2D(height, width, depth);
  const waterPrefix = prefix2D(water, width, depth);
  const vegetationPrefix = prefix2D(vegetation, width, depth);
  const heightWindow = windowMinMax(minSource, width, depth, cellsW, cellsD);
  const heightWindowMax = windowMinMax(maxSource, width, depth, cellsW, cellsD);
  const waterDepthWindow = windowMinMax(waterDepth, width, depth, cellsW, cellsD);

  const candidates: Candidate[] = [];
  for (let iz = 0; iz <= depth - cellsD; iz++) {
    for (let ix = 0; ix <= width - cellsW; ix++) {
      const loadedCount = rectSum(loadedPrefix, stride, ix, iz, ix + cellsW - 1, iz + cellsD - 1);
      if (loadedCount < cells) {
        continue;
      }
      const windowIndex = iz * heightWindow.width + ix;
      const min = heightWindow.min[windowIndex];
      const max = heightWindowMax.max[windowIndex];
      if (!Number.isFinite(min) || !Number.isFinite(max)) {
        continue;
      }
      const range = max - min;
      if (range > options.tolerance) {
        continue;
      }
      const waterCount = rectSum(waterPrefix, stride, ix, iz, ix + cellsW - 1, iz + cellsD - 1);
      const vegetationCount = rectSum(vegetationPrefix, stride, ix, iz, ix + cellsW - 1, iz + cellsD - 1);
      const waterFraction = waterCount / cells;
      const vegetationFraction = vegetationCount / cells;
      if (waterFraction > options.maxWater || vegetationFraction > options.maxVegetation) {
        continue;
      }
      const maxWaterDepth = waterDepthWindow.max[windowIndex] ?? 0;
      if (maxWaterDepth > options.maxWaterDepth) {
        continue;
      }
      const heightSum = rectSum(heightPrefix, stride, ix, iz, ix + cellsW - 1, iz + cellsD - 1);
      const meanHeight = heightSum / cells;
      const centerX = sample.from[0] + (ix + cellsW / 2) * step;
      const centerZ = sample.from[1] + (iz + cellsD / 2) * step;
      const distance = options.near
        ? Math.hypot(centerX - options.near[0], centerZ - options.near[1])
        : 0;
      const diagonal = Math.max(1, Math.hypot(cellsW * step, cellsD * step));
      const cheapScore = 3 * range
        + 40 * waterFraction
        + 20 * vegetationFraction
        + distance / diagonal;
      candidates.push({
        ix,
        iz,
        range,
        min,
        max,
        waterFraction,
        vegetationFraction,
        maxWaterDepth,
        distance,
        meanHeight,
        cheapScore,
      });
    }
  }

  candidates.sort((a, b) =>
    a.cheapScore - b.cheapScore
    || a.range - b.range
    || a.distance - b.distance
    || a.iz - b.iz
    || a.ix - b.ix);

  const chosen: Candidate[] = [];
  const chosenCells: Array<{ ix: number; iz: number }> = [];
  const maxChosen = Math.max(options.limit * 4, 8);
  for (const candidate of candidates) {
    if (chosen.length >= maxChosen) {
      break;
    }
    const overlaps = chosenCells.some((other) => {
      const overlapW = Math.min(candidate.ix + cellsW, other.ix + cellsW) - Math.max(candidate.ix, other.ix);
      const overlapD = Math.min(candidate.iz + cellsD, other.iz + cellsD) - Math.max(candidate.iz, other.iz);
      return overlapW > 0 && overlapD > 0;
    });
    if (overlaps) {
      continue;
    }
    chosen.push(candidate);
    chosenCells.push({ ix: candidate.ix, iz: candidate.iz });
  }

  const exactCandidates = chosen
    .map((candidate) => exactSite(sample, candidate, cellsW, cellsD, options))
    .sort((a, b) =>
      a.score - b.score
      || a.range - b.range
      || a.distance - b.distance
      || a.iz - b.iz
      || a.ix - b.ix);

  return exactCandidates.slice(0, options.limit).map((site) => {
    const x0 = sample.from[0] + site.ix * step;
    const z0 = sample.from[1] + site.iz * step;
    return {
      from: [x0, z0],
      to: [x0 + cellsW * step - 1, z0 + cellsD * step - 1],
      width: cellsW * step,
      depth: cellsD * step,
      requestedWidth: options.width,
      requestedDepth: options.depth,
      cells: [cellsW, cellsD],
      approximate: step > 1,
      groundY: {
        min: site.min,
        max: site.max,
        mean: round2(site.meanHeight),
        median: site.median,
      },
      suggestedGroundY: site.suggestedGroundY,
      buildBaseY: site.suggestedGroundY + 1,
      range: site.range,
      water: {
        columns: site.waterColumns,
        fraction: round2(site.waterColumns / cells),
        meanDepth: round2(site.waterColumns ? site.waterDepthTotal / site.waterColumns : 0),
        maxDepth: round2(site.maxWaterDepth),
      },
      vegetation: {
        columns: site.vegetationColumns,
        fraction: round2(site.vegetationColumns / cells),
        meanClearance: round2(site.vegetationColumns
          ? site.vegetationClearanceTotal / site.vegetationColumns
          : 0),
        maxClearance: round2(site.maxClearance),
      },
      surfaces: site.surfaces,
      estimatedFillBlocks: Math.round(site.fillBlocks * step * step),
      estimatedCutBlocks: Math.round(site.cutBlocks * step * step),
      score: site.score,
      scoreBreakdown: site.scoreBreakdown,
      distance: round2(site.distance),
    };
  });
}

interface ExactSite {
  ix: number;
  iz: number;
  min: number;
  max: number;
  range: number;
  meanHeight: number;
  median: number;
  suggestedGroundY: number;
  waterColumns: number;
  waterDepthTotal: number;
  maxWaterDepth: number;
  vegetationColumns: number;
  vegetationClearanceTotal: number;
  maxClearance: number;
  surfaces: Array<{ id: string; count: number; fraction: number }>;
  fillBlocks: number;
  cutBlocks: number;
  distance: number;
  score: number;
  scoreBreakdown: {
    range: number;
    water: number;
    vegetation: number;
    distance: number;
    deviation: number;
  };
}

function exactSite(
  sample: TerrainSample,
  candidate: Candidate,
  cellsW: number,
  cellsD: number,
  options: FlatSiteOptions,
): ExactSite {
  const heights: number[] = [];
  let waterColumns = 0;
  let waterDepthTotal = 0;
  let maxWaterDepth = 0;
  let vegetationColumns = 0;
  let vegetationClearanceTotal = 0;
  let maxClearance = 0;
  const surfaceCounts = new Map<string, number>();
  for (let dz = 0; dz < cellsD; dz++) {
    for (let dx = 0; dx < cellsW; dx++) {
      const index = (candidate.iz + dz) * sample.width + (candidate.ix + dx);
      const ground = sample.groundY[index];
      if (!isNumber(ground)) {
        continue;
      }
      heights.push(ground);
      const waterValue = sample.waterDepth[index];
      const water = isNumber(waterValue) ? Math.max(0, waterValue) : 0;
      if (water > 0) {
        waterColumns++;
        waterDepthTotal += water;
        maxWaterDepth = Math.max(maxWaterDepth, water);
      }
      const top = sample.topY[index];
      if (isNumber(top)) {
        const clearance = Math.max(0, top - ground - water);
        maxClearance = Math.max(maxClearance, clearance);
        if (clearance > options.vegetationThreshold) {
          vegetationColumns++;
          vegetationClearanceTotal += clearance;
        }
      }
      const surfaceIndex = sample.surface[index];
      if (isNumber(surfaceIndex)) {
        const state = sample.blockTable[surfaceIndex];
        if (state) {
          const id = baseBlockId(state);
          surfaceCounts.set(id, (surfaceCounts.get(id) ?? 0) + 1);
        }
      }
    }
  }

  heights.sort((a, b) => a - b);
  const min = heights.length ? heights[0] : candidate.min;
  const max = heights.length ? heights[heights.length - 1] : candidate.max;
  const mean = heights.length ? heights.reduce((sum, value) => sum + value, 0) / heights.length : candidate.meanHeight;
  const median = (() => {
    if (heights.length === 0) {
      return Math.round(candidate.meanHeight);
    }
    const mid = Math.floor(heights.length / 2);
    return heights.length % 2 === 1 ? heights[mid] : (heights[mid - 1] + heights[mid]) / 2;
  })();
  const suggested = options.target === "mean"
    ? Math.round(mean)
    : options.target === "median"
      ? Math.round(median)
      : options.target === "min"
        ? Math.round(min)
        : Math.round(max);

  let fillBlocks = 0;
  let cutBlocks = 0;
  let deviation = 0;
  for (const value of heights) {
    if (value < suggested) {
      fillBlocks += suggested - value;
    } else {
      cutBlocks += value - suggested;
    }
    deviation += Math.abs(value - suggested);
  }
  const meanDeviation = heights.length ? deviation / heights.length : 0;
  const distanceScore = candidate.distance / Math.max(1, Math.hypot(cellsW * sample.step, cellsD * sample.step));
  const waterScore = 40 * candidate.waterFraction + 2 * (waterColumns ? waterDepthTotal / waterColumns : 0);
  const vegetationScore = 20 * candidate.vegetationFraction;
  const rangeScore = 3 * candidate.range;
  const deviationScore = 0.5 * meanDeviation;
  const score = round2(rangeScore + waterScore + vegetationScore + distanceScore + deviationScore);
  const cells = cellsW * cellsD;
  const surfaces = [...surfaceCounts.entries()]
    .map(([id, count]) => ({ id, count, fraction: round2(count / cells) }))
    .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
    .slice(0, 5);

  return {
    ix: candidate.ix,
    iz: candidate.iz,
    min,
    max,
    range: max - min,
    meanHeight: mean,
    median: round2(median),
    suggestedGroundY: suggested,
    waterColumns,
    waterDepthTotal,
    maxWaterDepth,
    vegetationColumns,
    vegetationClearanceTotal,
    maxClearance,
    surfaces,
    fillBlocks,
    cutBlocks,
    distance: candidate.distance,
    score,
    scoreBreakdown: {
      range: round2(rangeScore),
      water: round2(waterScore),
      vegetation: round2(vegetationScore),
      distance: round2(distanceScore),
      deviation: round2(deviationScore),
    },
  };
}
