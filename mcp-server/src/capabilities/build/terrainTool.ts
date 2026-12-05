import { z } from "zod";
import type { ModClient } from "../../core/modClient.js";
import { runBuildScript, type SandboxResult } from "./sandbox.js";
import { terrainIndex } from "./terrain.js";
import { defineTool, type ToolDefinition } from "../../shared/toolkit.js";
import { ensureUsable, errorResult, requireInWorld, requireWorld } from "../../shared/toolResults.js";
import { deliverBuildResult } from "./delivery.js";
import { fetchTerrainSample } from "./worldSample.js";
import {
  buildTerraformScript,
  computeTerraformRegion,
  MAX_TERRAFORM_SAMPLES,
  pickTerraformGround,
  type TerraformSampleRegion,
} from "./terraform.js";

export function terrainToolDefinitions(mod: ModClient): ToolDefinition[] {
  return [
  defineTool({
    name: "edit_terrain",
    title: "Edit terrain",
    summary: "Flatten, smooth or repaint a terrain region in one call (dryRun / preview / export modes).",
    description:
      "Edit terrain in an inclusive X/Z region with a single call. operation flatten levels the whole region to y " +
      "(or to the mean/median/min/max ground height); smooth averages the ground; paint replaces the top layers without " +
      "changing height. Ground is read at step 1 and ground levels come from below vegetation/fluids. " +
      "y is the final ground surface Y (build floors at y+1). edgeBlend adds a ring OUTSIDE the region that fades back " +
      "to natural terrain. layers:{top,filler,deep} controls the materials; clearAbove removes vegetation; skipWater " +
      "(default true) leaves water columns untouched. Placement requires the target columns to be loaded and refuses to " +
      "bury the player.\n" +
      'mode selects the delivery: "place" (default) places blocks; "dryRun" returns statistics without placing; ' +
      '"preview" returns an isometric PNG; "export" writes a .litematic projection file (litematicName optional). ' +
      "dryRun/preview/export need no op permission; with mode \"place\" and no build permission the export happens " +
      "automatically. undo_last_job works as usual. " +
      "For custom combinations use run_build_script with worldSample.terrain and b.terrain.*.",
    inputSchema: {
      operation: z.enum(["flatten", "smooth", "paint"]).describe("Terrain operation"),
      from: z.tuple([z.number().int(), z.number().int()]).describe("First corner [x,z]"),
      to: z.tuple([z.number().int(), z.number().int()]).describe("Opposite corner [x,z]"),
      y: z
        .number()
        .int()
        .optional()
        .describe("flatten: final ground surface Y; omit to derive it from target. Ignored by smooth/paint"),
      target: z
        .enum(["fixed", "mean", "median", "min", "max"])
        .optional()
        .describe("flatten: how the target Y is derived when y is omitted (default median); fixed requires y"),
      tolerance: z
        .number()
        .int()
        .min(0)
        .max(64)
        .optional()
        .describe("Skip columns already within this many blocks of the target (default 0 flatten / 1 smooth)"),
      edgeBlend: z
        .number()
        .int()
        .min(0)
        .max(64)
        .optional()
        .describe("Ring outside the region that fades back to natural terrain (default 0)"),
      layers: z
        .object({
          top: z.string().optional().describe("Top layer block, e.g. minecraft:grass_block"),
          filler: z.string().optional().describe("Filler layer block, e.g. minecraft:dirt"),
          deep: z.string().optional().describe("Deep layer block, e.g. minecraft:stone"),
        })
        .optional()
        .describe("Fill materials; top defaults to each column's sampled surface"),
      topDepth: z.number().int().min(0).max(16).optional().describe("Top layer thickness (default 1)"),
      fillerDepth: z.number().int().min(0).max(16).optional().describe("Filler layer thickness (default 3)"),
      clearAbove: z
        .number()
        .int()
        .min(0)
        .max(64)
        .optional()
        .describe("Clear vegetation up to target+clearAbove (default 0)"),
      skipWater: z.boolean().optional().describe("Leave water columns untouched (default true)"),
      iterations: z.number().int().min(1).max(8).optional().describe("smooth passes (default 1)"),
      strength: z.number().min(0).max(1).optional().describe("smooth blend strength (default 0.5)"),
      material: z.string().optional().describe("paint: replacement block id (required for paint)"),
      depth: z.number().int().min(1).max(16).optional().describe("paint: layers to replace (default 1)"),
      mode: z
        .enum(["place", "dryRun", "preview", "export"])
        .optional()
        .describe(
          "Delivery mode: place (default) places blocks, dryRun returns statistics only, preview returns an isometric " +
            "PNG without placing, export writes a .litematic projection file. The last three need no op permission",
        ),
      litematicName: z
        .string()
        .optional()
        .describe('With mode:"export", file name for the .litematic (default derives from the job)'),
      previewSize: z.number().int().min(128).max(2048).optional().describe("Preview image size (default 768)"),
      previewView: z
        .enum(["iso", "front", "back", "east", "west", "top"])
        .optional()
        .describe("Preview camera: iso (default), front, back, east, west or top"),
      previewYaw: z
        .number()
        .min(0)
        .max(360)
        .optional()
        .describe("Custom preview azimuth in degrees (0 = front, 45 = iso); overrides previewView"),
      previewFocus: z
        .object({
          from: z.tuple([z.number().int(), z.number().int(), z.number().int()]),
          to: z.tuple([z.number().int(), z.number().int(), z.number().int()]),
        })
        .optional()
        .describe('With mode:"preview", render and frame only this region (useful for inspecting details)'),
      previewHtml: z
        .boolean()
        .optional()
        .describe(
          'With mode:"preview", also write a self-contained three.js HTML viewer to a temp file and return its path',
        ),
      previewContext: z
        .boolean()
        .optional()
        .describe('With mode:"preview", draw existing world blocks dimmed (default true)'),
      previewContextRadius: z
        .number()
        .int()
        .min(0)
        .max(32)
        .optional()
        .describe("Padding around the preview bounds (default 4)"),
      scriptTimeoutSeconds: z
        .number()
        .int()
        .min(1)
        .max(60)
        .optional()
        .describe("Sandbox execution limit (default 20)"),
      jobTimeoutSeconds: z
        .number()
        .int()
        .min(1)
        .max(1800)
        .optional()
        .describe("How long to wait for placement (default 180)"),
      maxOps: z.number().int().min(1).max(2_000_000).optional().describe("Block operation cap (default 500000)"),
      autoState: z
        .boolean()
        .optional()
        .describe("Fill layout-dependent states after the terrain edit (default true)"),
      verbose: z
        .boolean()
        .optional()
        .describe("Return full job details (samples, logs, worldSample); default false keeps the response small"),
    },
    async handler(args) {
      try {
        const notReady = await ensureUsable(mod);
        if (notReady) {
          return errorResult(notReady);
        }
        const player = await mod.getPlayerState();
        const deliveryMode = args.mode ?? "place";
        const wantsPreview = deliveryMode === "preview";
        const wantsDryRun = deliveryMode === "dryRun";
        const wantsExport = deliveryMode === "export";
        const placesBlocks = deliveryMode === "place";
        if (args.previewFocus && !wantsPreview) {
          return errorResult('previewFocus requires mode:"preview".');
        }
        if (args.previewHtml && !wantsPreview) {
          return errorResult('previewHtml requires mode:"preview".');
        }
        if (args.previewContextRadius !== undefined && !wantsPreview) {
          return errorResult('previewContextRadius requires mode:"preview".');
        }
        if (args.previewYaw !== undefined && !wantsPreview) {
          return errorResult('previewYaw requires mode:"preview".');
        }
        if (args.litematicName && !wantsExport) {
          return errorResult('litematicName requires mode:"export".');
        }
        const exportFallsBack = (player.strategy ?? "none") === "none" && placesBlocks;
        const worldError =
          !placesBlocks || exportFallsBack ? requireInWorld(player) : requireWorld(player);
        if (worldError) {
          return errorResult(worldError);
        }
        if (args.operation === "paint" && !args.material) {
          return errorResult("edit_terrain paint requires material (a block id).");
        }
        if (args.operation === "flatten" && args.target === "fixed" && args.y === undefined) {
          return errorResult('edit_terrain flatten with target:"fixed" requires y.');
        }
        if (args.y !== undefined) {
          const minY = player.minY ?? -64;
          const maxY = player.maxY ?? 319;
          if (args.y < minY || args.y > maxY) {
            return errorResult(`y ${args.y} is outside the world height range ${minY}..${maxY}.`);
          }
        }

        let region: TerraformSampleRegion;
        try {
          region = computeTerraformRegion(args.from, args.to, args.edgeBlend, args.operation);
        } catch (error) {
          return errorResult((error as Error).message);
        }

        const fetchedTerrain = await fetchTerrainSample(
          mod,
          {
            from: [region.sampleX1, region.sampleZ1],
            to: [region.sampleX2, region.sampleZ2],
            step: 1,
            maxSamples: MAX_TERRAFORM_SAMPLES,
            includeBiome: false,
            maxScanDepth: 96,
          },
          "Terrain sample failed",
        );
        if ("error" in fetchedTerrain) {
          return errorResult(fetchedTerrain.error);
        }
        const sample = fetchedTerrain.sample;
        const extraHints: string[] = [];
        const sampleWarnings: string[] = [];
        let unloadedMain = 0;
        for (let z = region.z1; z <= region.z2; z++) {
          for (let x = region.x1; x <= region.x2; x++) {
            const index = terrainIndex(sample, x, z);
            if (index < 0 || typeof sample.groundY[index] !== "number") {
              unloadedMain++;
            }
          }
        }
        if (unloadedMain > 0) {
          const message = `${unloadedMain} column(s) in the target region are unloaded or have no ground.`;
          if (placesBlocks) {
            return errorResult(`${message} Move closer or narrow the region, or use mode:"dryRun".`);
          }
          sampleWarnings.push(`${message} Those columns will be skipped.`);
        }
        if (sample.coverage && sample.coverage.unloadedSamples > unloadedMain) {
          extraHints.push(
            `${sample.coverage.unloadedSamples - unloadedMain} unloaded column(s) in the edgeBlend ring will be skipped.`,
          );
        }

        const playerInside = typeof player.x === "number"
          && typeof player.z === "number"
          && Math.floor(player.x) >= region.x1
          && Math.floor(player.x) <= region.x2
          && Math.floor(player.z) >= region.z1
          && Math.floor(player.z) <= region.z2;
        if (playerInside && args.operation === "flatten") {
          const targetY = args.y ?? pickTerraformGround(
            sample,
            region,
            args.target && args.target !== "fixed" ? args.target : "median",
            args.skipWater !== false,
          );
          const feetY = Math.floor(player.y ?? 0);
          if (targetY !== null && targetY >= feetY) {
            const message = `The target ground Y ${targetY} is at/above the player's feet (y=${feetY}).`;
            if (placesBlocks) {
              return errorResult(`${message} Move out of the region or lower the target, or use mode:"dryRun".`);
            }
            sampleWarnings.push(message);
          }
        } else if (playerInside && args.operation === "smooth" && placesBlocks) {
          extraHints.push(
            "The player is inside the smoothed region; terrain changes near the player may push or trap them.",
          );
        }

        const scriptOptions: Record<string, unknown> = {
          from: [region.x1, region.z1],
          to: [region.x2, region.z2],
          ...(args.y !== undefined ? { y: args.y } : {}),
          ...(args.target !== undefined ? { mode: args.target } : {}),
          ...(args.tolerance !== undefined ? { tolerance: args.tolerance } : {}),
          ...(args.edgeBlend !== undefined ? { edgeBlend: args.edgeBlend } : {}),
          ...(args.layers ? { layers: args.layers } : {}),
          ...(args.topDepth !== undefined ? { topDepth: args.topDepth } : {}),
          ...(args.fillerDepth !== undefined ? { fillerDepth: args.fillerDepth } : {}),
          ...(args.clearAbove !== undefined ? { clearAbove: args.clearAbove } : {}),
          ...(args.skipWater !== undefined ? { skipWater: args.skipWater } : {}),
          ...(args.iterations !== undefined ? { iterations: args.iterations } : {}),
          ...(args.strength !== undefined ? { strength: args.strength } : {}),
          ...(args.material !== undefined ? { material: args.material } : {}),
          ...(args.depth !== undefined ? { depth: args.depth } : {}),
        };
        const script = buildTerraformScript(args.operation, scriptOptions);

        const palette = await mod.getPalette();
        const anchorY = Math.max(
          player.minY ?? -64,
          Math.min(player.maxY ?? 319, Math.floor(player.y ?? 64)),
        );
        const anchor: [number, number, number] = [
          Math.floor((region.x1 + region.x2) / 2),
          anchorY,
          Math.floor((region.z1 + region.z2) / 2),
        ];
        let result: SandboxResult;
        try {
          result = await runBuildScript(script, {
            player,
            palette,
            anchor,
            world: { terrain: sample },
            timeoutMs: (args.scriptTimeoutSeconds ?? 20) * 1000,
            maxOps: args.maxOps ?? 500_000,
            autoState: args.autoState ?? true,
          });
        } catch (error) {
          return errorResult(`Terraform script failed: ${(error as Error).message}`);
        }

        let terrainStats: Record<string, unknown> | null = null;
        let terrainStatsError: string | null = null;
        if (result.meta && typeof result.meta === "object" && !Array.isArray(result.meta)) {
          const meta = result.meta as Record<string, unknown>;
          if (meta.terrain && typeof meta.terrain === "object" && !Array.isArray(meta.terrain)) {
            terrainStats = meta.terrain as Record<string, unknown>;
          }
        }
        if (!terrainStats && !result.error) {
          terrainStatsError = "The terrain helper did not return statistics.";
        }
        if (terrainStats) {
          const skipped = terrainStats.skipped as Record<string, number> | undefined;
          if (skipped?.unloaded) {
            extraHints.push(`${skipped.unloaded} unloaded column(s) were skipped.`);
          }
          if (skipped?.water && args.skipWater !== false) {
            extraHints.push(
              `${skipped.water} water column(s) were left untouched; pass skipWater:false to fill above the water surface.`,
            );
          }
          if (terrainStats.modified === 0) {
            extraHints.push("No columns changed; the terrain already matched the target.");
          }
          const warnings = terrainStats.warnings;
          if (Array.isArray(warnings)) {
            extraHints.push(...warnings.filter((warning): warning is string => typeof warning === "string"));
          }
        }

        const sampleMeta = {
          from: [region.sampleX1, region.sampleZ1],
          to: [region.sampleX2, region.sampleZ2],
          step: sample.step,
          width: sample.width,
          depth: sample.depth,
          samples: sample.width * sample.depth,
          loaded: sample.coverage?.loadedSamples ?? null,
          unloaded: sample.coverage?.unloadedSamples ?? null,
        };

        return deliverBuildResult({
          mod,
          player,
          palette,
          result,
          worldMeta: { terrain: sampleMeta },
          sampleWarnings,
          dryRun: wantsDryRun,
          preview: wantsPreview
            ? {
                size: args.previewSize,
                view: args.previewView,
                yaw: args.previewYaw,
                html: Boolean(args.previewHtml),
                focus: args.previewFocus,
                context: args.previewContext ?? true,
                contextRadius: args.previewContextRadius,
              }
            : undefined,
          verbose: args.verbose ?? false,
          jobTimeoutSeconds: args.jobTimeoutSeconds ?? 180,
          exportLitematic: wantsExport,
          litematicName: args.litematicName,
          extraHints,
          extraResponse: {
            terrain: terrainStats,
            ...(terrainStatsError ? { terrainStatsError } : {}),
          },
        });
      } catch (error) {
        return errorResult((error as Error).message);
      }
    },
  }),
  ];
}
