import { terrainSampleFromResult } from "./terrain.js";
import type { ModClient } from "../../core/modClient.js";
import type { TerrainSample, WorldSample } from "../../core/domain.js";
import type { BlockQueryResult, HeightmapQueryResult } from "../../core/protocol.js";
import { compactToSample } from "./helpers.js";

/**
 * World-sample prefetch orchestration for run_build_script and the shared
 * step-1 terrain fetch used by edit_terrain and get_heightmap(ground:true).
 */

export interface WorldSampleRequest {
  heightmap?: {
    from: [number, number];
    to: [number, number];
    heightmap?: "WORLD_SURFACE" | "OCEAN_FLOOR" | "MOTION_BLOCKING" | "MOTION_BLOCKING_NO_LEAVES";
    includeTopBlock?: boolean;
  };
  blocks?: {
    from: [number, number, number];
    to: [number, number, number];
    includeAir?: boolean;
    includeBlockEntities?: boolean;
    limit?: number;
    filter?: string | string[];
  };
  terrain?: {
    from: [number, number];
    to: [number, number];
    step?: number;
    maxSamples?: number;
    includeBiome?: boolean;
    maxScanDepth?: number;
    includeLayers?: boolean;
    maxLayers?: number;
  };
}

export interface FetchedWorldSample {
  worldSample: WorldSample | undefined;
  sampleWarnings: string[];
  blockSampleMeta?: Record<string, unknown>;
  terrainSampleMeta?: Record<string, unknown>;
}

/**
 * Fetches the requested heightmap/block/terrain samples before the sandbox
 * runs. Returns the first fetch error verbatim so the caller can surface it
 * exactly as before.
 */
export async function fetchWorldSample(
  mod: ModClient,
  request: WorldSampleRequest | undefined,
): Promise<{ error: string } | FetchedWorldSample> {
  let worldSample: WorldSample | undefined;
  const sampleWarnings: string[] = [];
  let blockSampleMeta: Record<string, unknown> | undefined;
  let terrainSampleMeta: Record<string, unknown> | undefined;
  if (request?.heightmap) {
    try {
      const sampled = (await mod.worldQuery({
        kind: "heightmap",
        ...request.heightmap,
      })) as HeightmapQueryResult;
      worldSample = {
        heightmap: {
          from: sampled.from,
          to: sampled.to,
          width: sampled.width,
          depth: sampled.depth,
          ys: sampled.ys,
          blocks: sampled.blocks,
        },
      };
    } catch (error) {
      return { error: `World sample failed: ${(error as Error).message}` };
    }
  }
  if (request?.blocks) {
    const blockRequest = request.blocks;
    try {
      const sampled = (await mod.worldQuery({
        kind: "blocks",
        from: blockRequest.from,
        to: blockRequest.to,
        skipAir: !blockRequest.includeAir,
        compact: true,
        includeBlockEntities: blockRequest.includeBlockEntities !== false,
        limit: blockRequest.limit ?? 65_536,
        filter: blockRequest.filter,
      })) as BlockQueryResult;
      const compact = compactToSample(sampled);
      if (!compact) {
        return { error: "World block sample failed: the mod did not return a compact block sample" };
      }
      worldSample = { ...(worldSample ?? {}), blocks: compact };
      blockSampleMeta = {
        from: sampled.from,
        to: sampled.to,
        cells: compact.cells.length,
        matched: sampled.matched,
        truncated: sampled.truncated,
      };
      if (sampled.truncated) {
        sampleWarnings.push(
          `World block sample was truncated at ${compact.cells.length} cells; ` +
            "raise worldSample.blocks.limit or narrow the region.",
        );
      }
      if (sampled.unloadedChunks > 0) {
        sampleWarnings.push(
          `${sampled.unloadedChunks} unloaded chunk(s) in the block sample were skipped.`,
        );
      }
    } catch (error) {
      return { error: `World block sample failed: ${(error as Error).message}` };
    }
  }
  if (request?.terrain) {
    const terrainRequest = request.terrain;
    try {
      const sampled = await mod.worldQuery(
        {
          kind: "terrain",
          ...terrainRequest,
        },
        60_000,
      );
      if (sampled.kind !== "terrain") {
        return { error: "World terrain sample failed: the mod did not return a terrain sample" };
      }
      const sample = terrainSampleFromResult(sampled);
      worldSample = { ...(worldSample ?? {}), terrain: sample };
      terrainSampleMeta = {
        from: sample.from,
        to: sample.to,
        step: sample.step,
        width: sample.width,
        depth: sample.depth,
        samples: sampled.samples,
        loaded: sampled.loadedSamples,
        unloaded: sampled.unloadedSamples,
      };
      if (sampled.unloadedSamples > 0) {
        sampleWarnings.push(
          `${sampled.unloadedSamples} unloaded terrain column(s) were skipped.`,
        );
      }
      if (sampled.noGroundColumns > 0) {
        sampleWarnings.push(
          `${sampled.noGroundColumns} terrain column(s) had no solid ground within the scan depth.`,
        );
      }
      if (sample.step > 1) {
        sampleWarnings.push(
          `Terrain sample uses step ${sample.step}; b.terrain.* requires step 1 ` +
            "(raise maxSamples or narrow the region).",
        );
      }
    } catch (error) {
      return { error: `World terrain sample failed: ${(error as Error).message}` };
    }
  }
  return { worldSample, sampleWarnings, blockSampleMeta, terrainSampleMeta };
}

/**
 * Fetches a step-1 terrain sample shared by edit_terrain and the ground mode of
 * get_heightmap. `label` reproduces the caller-specific error messages.
 */
export async function fetchTerrainSample(
  mod: ModClient,
  request: {
    from: [number, number];
    to: [number, number];
    step?: number;
    maxSamples?: number;
    includeBiome?: boolean;
    maxScanDepth?: number;
  },
  label: string,
): Promise<{ error: string } | { sample: TerrainSample; result: Extract<Awaited<ReturnType<ModClient["worldQuery"]>>, { kind: "terrain" }> }> {
  try {
    const sampled = await mod.worldQuery({ kind: "terrain", ...request }, 60_000);
    if (sampled.kind !== "terrain") {
      return { error: `${label}: the mod did not return a terrain sample` };
    }
    return { sample: terrainSampleFromResult(sampled), result: sampled };
  } catch (error) {
    return { error: `${label}: ${(error as Error).message}` };
  }
}
