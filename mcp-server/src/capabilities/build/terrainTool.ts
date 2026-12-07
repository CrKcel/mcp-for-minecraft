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
    audience: "creative",
    summary: "Flatten, smooth or repaint a terrain region in one call (dryRun / preview / export modes).",
    description:
      "Flatten, smooth, or repaint terrain in an X/Z region. " +
      "y is the final ground surface Y (build floors at y+1). " +
      "Supports place (default), dryRun, preview (PNG), and export (.litematic) modes.",
    inputSchema: {
      operation: z.enum(["flatten", "smooth", "paint"]).describe("Terrain operation"),
      from: z.tuple([z.number().int(), z.number().int()]).describe("Start [x,z]"),
      to: z.tuple([z.number().int(), z.number().int()]).describe("End [x,z]"),
      y: z.number().int().optional().describe("flatten: target ground Y (omit to derive via target)"),
      target: z
        .enum(["fixed", "mean", "median", "min", "max"])
        .optional()
        .describe("flatten: target Y mode when y is omitted (default median)"),
      tolerance: z
        .number()
        .int()
        .min(0)
        .max(64)
        .optional()
        .describe("Skip columns within N blocks of target (default 0 flatten / 1 smooth)"),
      edgeBlend: z
        .number()
        .int()
        .min(0)
        .max(64)
        .optional()
        .describe("Outer blend ring width in blocks (default 0)"),
      layers: z
        .object({
          top: z.string().optional().describe("Top block id"),
          filler: z.string().optional().describe("Filler block id"),
          deep: z.string().optional().describe("Deep block id"),
        })
        .optional()
        .describe("Fill materials (top defaults to existing surface)"),
      topDepth: z.number().int().min(0).max(16).optional().describe("Top layer depth (default 1)"),
      fillerDepth: z.number().int().min(0).max(16).optional().describe("Filler layer depth (default 3)"),
      clearAbove: z
        .number()
        .int()
        .min(0)
        .max(64)
        .optional()
        .describe("Clear vegetation up to target+N (default 0)"),
      skipWater: z.boolean().optional().describe("Leave water untouched (default true)"),
      iterations: z.number().int().min(1).max(8).optional().describe("smooth: passes (default 1)"),
      strength: z.number().min(0).max(1).optional().describe("smooth: blend strength (default 0.5)"),
      material: z.string().optional().describe("paint: block id (required for paint)"),
      depth: z.number().int().min(1).max(16).optional().describe("paint: layers to replace (default 1)"),
      mode: z
        .enum(["place", "dryRun", "preview", "export"])
        .optional()
        .describe("Delivery mode (default place); auto-exports .litematic if placement is not permitted"),
      litematicName: z.string().optional().describe('Output filename for mode:"export"'),
      previewSize: z.number().int().min(128).max(2048).optional().describe("Preview PNG size in px (default 768)"),
      previewView: z
        .enum(["iso", "front", "back", "east", "west", "top"])
        .optional()
        .describe("Preview camera angle (default iso)"),
      previewYaw: z
        .number()
        .min(0)
        .max(360)
        .optional()
        .describe("Custom preview azimuth in degrees; overrides previewView"),
      previewFocus: z
        .object({
          from: z.tuple([z.number().int(), z.number().int(), z.number().int()]),
          to: z.tuple([z.number().int(), z.number().int(), z.number().int()]),
        })
        .optional()
        .describe('Sub-region to frame in mode:"preview"'),
      previewHtml: z.boolean().optional().describe('With mode:"preview", also write an HTML viewer'),
      previewContext: z.boolean().optional().describe('Render surrounding world dimmed in mode:"preview" (default true)'),
      previewContextRadius: z.number().int().min(0).max(32).optional().describe("Context padding (default 4)"),
      scriptTimeoutSeconds: z.number().int().min(1).max(60).optional().describe("Script timeout in seconds (default 20)"),
      jobTimeoutSeconds: z.number().int().min(1).max(1800).optional().describe("Placement timeout in seconds (default 180)"),
      maxOps: z.number().int().min(1).max(2_000_000).optional().describe("Max block ops (default 500000)"),
      autoState: z.boolean().optional().describe("Auto-connect stairs/fences/walls (default true)"),
      verbose: z.boolean().optional().describe("Include full samples and logs (default false)"),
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
            return errorResult(
              `${message} Ask the player to stay near the target area so chunks stay loaded (do not teleport the player), narrow the region, or use mode:"dryRun".`,
            );
          }
          sampleWarnings.push(`${message} Those columns will be skipped.`);
        }
        if (sample.coverage && sample.coverage.unloadedSamples > unloadedMain) {
          extraHints.push(
            `${sample.coverage.unloadedSamples - unloadedMain} unloaded column(s) in the edgeBlend ring will be skipped.`,
          );
        }

        const isCreativeOrSpectator = Boolean(
          player.creative ||
          player.spectator ||
          player.gameMode === "creative" ||
          player.gameMode === "spectator",
        );
        const playerInside = !isCreativeOrSpectator
          && typeof player.x === "number"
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
        const derivedGroundY = args.y ?? pickTerraformGround(sample, region, "median", true) ?? 64;
        const anchorY = Math.max(
          player.minY ?? -64,
          Math.min(player.maxY ?? 319, Math.floor(derivedGroundY)),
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
