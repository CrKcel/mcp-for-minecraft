import { terrainIndex } from "./terrain.js";
import type { TerrainSample } from "../../core/types.js";

/**
 * Terraform planning: sample-region math and the guest-script snippet generator
 * shared by the edit_terrain tool.
 */

export const MAX_TERRAFORM_SAMPLES = 65_536;

export interface TerraformSampleRegion {
  x1: number;
  z1: number;
  x2: number;
  z2: number;
  width: number;
  depth: number;
  margin: number;
  sampleX1: number;
  sampleZ1: number;
  sampleX2: number;
  sampleZ2: number;
  sampleColumns: number;
}

export function computeTerraformRegion(
  from: [number, number],
  to: [number, number],
  edgeBlend: number | undefined,
  operation: "flatten" | "smooth" | "paint",
): TerraformSampleRegion {
  const x1 = Math.min(from[0], to[0]);
  const x2 = Math.max(from[0], to[0]);
  const z1 = Math.min(from[1], to[1]);
  const z2 = Math.max(from[1], to[1]);
  const margin = operation === "paint" ? 0 : Math.max(0, Math.min(64, edgeBlend ?? 0));
  const sampleX1 = x1 - margin;
  const sampleZ1 = z1 - margin;
  const sampleX2 = x2 + margin;
  const sampleZ2 = z2 + margin;
  const sampleColumns = (sampleX2 - sampleX1 + 1) * (sampleZ2 - sampleZ1 + 1);
  if (sampleColumns > MAX_TERRAFORM_SAMPLES) {
    throw new Error(
      `Terrain region plus edgeBlend is ${sampleColumns} columns; maximum is ${MAX_TERRAFORM_SAMPLES}. ` +
        "Reduce the region or edgeBlend.",
    );
  }
  return {
    x1,
    z1,
    x2,
    z2,
    width: x2 - x1 + 1,
    depth: z2 - z1 + 1,
    margin,
    sampleX1,
    sampleZ1,
    sampleX2,
    sampleZ2,
    sampleColumns,
  };
}

export function buildTerraformScript(
  operation: "flatten" | "smooth" | "paint",
  options: Record<string, unknown>,
): string {
  return `var __terrainStats = b.terrain.${operation}(${JSON.stringify(options)});\nb.meta({ terrain: __terrainStats });\n`;
}

export function pickTerraformGround(
  sample: TerrainSample,
  region: TerraformSampleRegion,
  mode: "mean" | "median" | "min" | "max",
  skipWater: boolean,
): number | null {
  const values: number[] = [];
  for (let z = region.z1; z <= region.z2; z++) {
    for (let x = region.x1; x <= region.x2; x++) {
      const index = terrainIndex(sample, x, z);
      if (index < 0) {
        continue;
      }
      const ground = sample.groundY[index];
      if (typeof ground !== "number") {
        continue;
      }
      const water = sample.waterDepth[index];
      if (skipWater && typeof water === "number" && water > 0) {
        continue;
      }
      values.push(ground);
    }
  }
  if (values.length === 0) {
    return null;
  }
  values.sort((a, b) => a - b);
  if (mode === "mean") {
    return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
  }
  if (mode === "min") {
    return values[0];
  }
  if (mode === "max") {
    return values[values.length - 1];
  }
  const middle = Math.floor(values.length / 2);
  const median = values.length % 2 === 1
    ? values[middle]
    : (values[middle - 1] + values[middle]) / 2;
  return Math.round(median);
}
