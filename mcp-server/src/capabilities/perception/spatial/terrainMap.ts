import type { TerrainSample } from "../../../core/domain.js";
import { baseBlockId } from "../../build/blockSpec.js";
import { sortedMedian } from "../../build/terrain.js";

export interface TerrainAsciiMap {
  width: number;
  depth: number;
  cellSizeX: number;
  cellSizeZ: number;
  refY: number | null;
  elevStep: number;
  landform: string[];
  elevation: string[];
  legend: string;
  text: string;
}

const NATURAL_SURFACES = new Set([
  "minecraft:grass_block",
  "minecraft:dirt",
  "minecraft:coarse_dirt",
  "minecraft:rooted_dirt",
  "minecraft:podzol",
  "minecraft:mycelium",
  "minecraft:sand",
  "minecraft:red_sand",
  "minecraft:gravel",
  "minecraft:clay",
  "minecraft:stone",
  "minecraft:deepslate",
  "minecraft:andesite",
  "minecraft:diorite",
  "minecraft:granite",
  "minecraft:tuff",
  "minecraft:calcite",
  "minecraft:snow_block",
  "minecraft:ice",
  "minecraft:packed_ice",
  "minecraft:blue_ice",
  "minecraft:terracotta",
  "minecraft:mud",
  "minecraft:sandstone",
  "minecraft:red_sandstone",
  "minecraft:netherrack",
  "minecraft:soul_sand",
  "minecraft:soul_soil",
  "minecraft:basalt",
  "minecraft:blackstone",
  "minecraft:end_stone",
  "minecraft:moss_block",
  "minecraft:dripstone_block",
]);

function isArtificialSurface(blockId: string | undefined): boolean {
  if (!blockId) {
    return false;
  }
  const base = baseBlockId(blockId);
  if (NATURAL_SURFACES.has(base)) {
    return false;
  }
  if (base.endsWith("_terracotta") || base.endsWith("_ore")) {
    return false;
  }
  return true;
}

/**
 * Downsample a TerrainSample into compact 2D ASCII landform + relative elevation maps
 * so an LLM can immediately see spatial layout (N/S/E/W water, cliffs, forests, structures).
 */
export function renderTerrainAsciiMap(
  sample: TerrainSample,
  options: { mapSize?: number; playerPos?: [number, number, number] } = {},
): TerrainAsciiMap {
  const maxDim = Math.max(4, Math.min(32, Math.floor(options.mapSize ?? 16)));
  const outW = Math.min(sample.width, maxDim);
  const outD = Math.min(sample.depth, maxDim);
  const cellSizeX = Math.round(((sample.to[0] - sample.from[0] + 1) / outW) * 10) / 10;
  const cellSizeZ = Math.round(((sample.to[1] - sample.from[1] + 1) / outD) * 10) / 10;

  // Compute global median groundY as elevation reference 0
  const allGrounds: number[] = [];
  for (let i = 0; i < sample.groundY.length; i++) {
    const g = sample.groundY[i];
    if (typeof g === "number" && Number.isFinite(g)) {
      allGrounds.push(g);
    }
  }
  allGrounds.sort((a, b) => a - b);
  const refY = sortedMedian(allGrounds);
  const minY = allGrounds.length > 0 ? allGrounds[0] : 0;
  const maxY = allGrounds.length > 0 ? allGrounds[allGrounds.length - 1] : 0;
  const maxDeviation = refY === null ? 1 : Math.max(Math.abs(maxY - refY), Math.abs(refY - minY));
  // Adaptive elevation step so +/-9 buckets cover the full terrain range cleanly
  const elevStep = Math.max(1, Math.ceil(maxDeviation / 9));

  const playerCol =
    options.playerPos &&
    options.playerPos[0] >= sample.from[0] &&
    options.playerPos[0] <= sample.to[0] &&
    options.playerPos[2] >= sample.from[1] &&
    options.playerPos[2] <= sample.to[1]
      ? {
          cx: Math.min(
            outW - 1,
            Math.max(0, Math.floor(((options.playerPos[0] - sample.from[0]) / Math.max(1, sample.to[0] - sample.from[0] + 1)) * outW)),
          ),
          cz: Math.min(
            outD - 1,
            Math.max(0, Math.floor(((options.playerPos[2] - sample.from[1]) / Math.max(1, sample.to[1] - sample.from[1] + 1)) * outD)),
          ),
        }
      : null;

  const landform: string[] = [];
  const elevation: string[] = [];

  for (let oz = 0; oz < outD; oz++) {
    const zStart = Math.floor((oz * sample.depth) / outD);
    const zEnd = Math.max(zStart + 1, Math.floor(((oz + 1) * sample.depth) / outD));
    let lfRow = "";
    let elRow = "";

    for (let ox = 0; ox < outW; ox++) {
      const xStart = Math.floor((ox * sample.width) / outW);
      const xEnd = Math.max(xStart + 1, Math.floor(((ox + 1) * sample.width) / outW));

      let valid = 0;
      let sumGround = 0;
      let cellMinY = Infinity;
      let cellMaxY = -Infinity;
      let waterCols = 0;
      let maxWater = 0;
      let vegCols = 0;
      let artificialCols = 0;

      for (let iz = zStart; iz < zEnd; iz++) {
        for (let ix = xStart; ix < xEnd; ix++) {
          const idx = iz * sample.width + ix;
          const g = sample.groundY[idx];
          if (typeof g !== "number" || !Number.isFinite(g)) {
            continue;
          }
          valid++;
          sumGround += g;
          if (g < cellMinY) cellMinY = g;
          if (g > cellMaxY) cellMaxY = g;

          const wd = sample.waterDepth[idx];
          if (typeof wd === "number" && wd > 0) {
            waterCols++;
            if (wd > maxWater) maxWater = wd;
          }
          const top = sample.topY[idx];
          if (typeof top === "number" && top - g >= 2 && !(typeof wd === "number" && wd > 0)) {
            vegCols++;
          }
          const surfIdx = sample.surface[idx];
          if (typeof surfIdx === "number" && surfIdx >= 0 && isArtificialSurface(sample.blockTable[surfIdx])) {
            artificialCols++;
          }
        }
      }

      if (valid === 0) {
        lfRow += "?";
        elRow += "?";
        continue;
      }

      const avgGround = sumGround / valid;
      const cellRange = cellMaxY - cellMinY;

      // Landform symbol priority: player > artificial > water > steep cliff > forest > plain
      let lfChar = ".";
      if (playerCol && playerCol.cx === ox && playerCol.cz === oz) {
        lfChar = "@";
      } else if (artificialCols / valid >= 0.35) {
        lfChar = "#";
      } else if (waterCols / valid >= 0.4) {
        lfChar = maxWater >= 3 ? "≈" : "~";
      } else if (cellRange >= 4) {
        lfChar = "^";
      } else if (vegCols / valid >= 0.35) {
        lfChar = "T";
      }
      lfRow += lfChar;

      // Elevation symbol: 0 = refY, 1-9 = higher (+1..+9 steps), a-i = lower (-1..-9 steps)
      if (refY === null) {
        elRow += "?";
      } else {
        const delta = Math.round((avgGround - refY) / elevStep);
        if (delta === 0) {
          elRow += "0";
        } else if (delta > 0) {
          elRow += String(Math.min(9, delta));
        } else {
          const idx = Math.min(9, -delta) - 1;
          elRow += String.fromCharCode("a".charCodeAt(0) + idx);
        }
      }
    }
    landform.push(lfRow);
    elevation.push(elRow);
  }

  const refLabel = refY === null ? "n/a" : String(Math.round(refY));
  const legend =
    `Landform: .=plain  ~=shallow water  ≈=deep water  T=trees/veg  ^=steep  #=built  ?=unloaded  @=player | ` +
    `Elevation (refY=${refLabel}, step=${elevStep}): 0=ref, 1..9=+1..+9*step, a..i=-1..-9*step`;

  const header =
    `# Terrain Map X:${sample.from[0]}..${sample.to[0]} (W->E), Z:${sample.from[1]}..${sample.to[1]} (N->S) | ` +
    `${outW}x${outD} (~${cellSizeX}x${cellSizeZ} blocks/cell)`;

  const text = [
    header,
    `# ${legend}`,
    "[Landform] (N=top)",
    ...landform,
    "[Elevation] (N=top)",
    ...elevation,
  ].join("\n");

  return {
    width: outW,
    depth: outD,
    cellSizeX,
    cellSizeZ,
    refY: refY === null ? null : Math.round(refY),
    elevStep,
    landform,
    elevation,
    legend,
    text,
  };
}
