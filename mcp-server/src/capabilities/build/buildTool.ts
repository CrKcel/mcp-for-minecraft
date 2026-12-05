import { z } from "zod";
import type { ModClient } from "../../core/modClient.js";
import { runBuildScript } from "./sandbox.js";
import { defineTool, type ToolDefinition } from "../../shared/toolkit.js";
import { ensureUsable, errorResult, requireInWorld, requireWorld } from "../../shared/toolResults.js";
import { deliverBuildResult } from "./delivery.js";
import { SCRIPT_CHEAT_SHEET } from "./guide.js";
import { fetchWorldSample } from "./worldSample.js";

export function buildToolDefinitions(mod: ModClient): ToolDefinition[] {
  return [
  defineTool({
    name: "run_build_script",
    title: "Run building script",
    summary: "Place blocks by writing a JavaScript build script (dryRun / preview / export modes).",
    description:
      "Build in Minecraft by writing JavaScript. The script records blocks with the b builder and the game places them " +
      "(directly in singleplayer, batched /setblock and /fill on servers with op level 2). Scripts can also place signs, " +
      "banners, containers, item frames, armor stands and other decorations. Use query_blocks (includeData for block " +
      "entities) and query_entities for authoritative verification, and capture_view for visuals.\n" +
      "mode selects the delivery: \"place\" (default) places blocks; \"dryRun\" returns statistics only; \"preview\" " +
      "renders an isometric PNG without placing (previewView iso/front/back/east/west/top or previewYaw, previewFocus, " +
      "previewContext, previewHtml); " +
      "\"export\" writes a .litematic projection file for the Litematica (投影) mod instead of placing (litematicName " +
      "optional). dryRun/preview/export need no op permission; with mode \"place\" and no build permission the export " +
      "happens automatically so the player can preview or hand-build the design.\n" +
      "Pass anchor for a reproducible origin. worldSample prefetches heightmap/blocks/terrain before the sandbox runs: " +
      "world.height/topBlock/loaded, world.getBlock/blocks/eachBlock (+ b.snapshotRegion), and ground data " +
      "world.groundY/surface/waterDepth/biome (+ b.terrain.flatten/smooth/paint; sample must cover region plus edgeBlend).\n\n" +
      SCRIPT_CHEAT_SHEET,
    inputSchema: {
      script: z.string().describe("JavaScript source using b, palette and player"),
      mode: z
        .enum(["place", "dryRun", "preview", "export"])
        .optional()
        .describe(
          "Delivery mode: place (default) places blocks, dryRun returns statistics only, preview returns an isometric " +
            "PNG without placing, export writes a .litematic projection file. The last three need no op permission",
        ),
      anchor: z
        .tuple([z.number().int(), z.number().int(), z.number().int()])
        .optional()
        .describe(
          "Deterministic origin for b.origin() and b.at() with no arguments. Defaults to the player's block position at script start.",
        ),
      litematicName: z
        .string()
        .optional()
        .describe('With mode:"export", file name for the .litematic (default derives from the job)'),
      previewSize: z
        .number()
        .int()
        .min(128)
        .max(2048)
        .optional()
        .describe("Preview image size in pixels (default 768)"),
      previewView: z
        .enum(["iso", "front", "back", "east", "west", "top"])
        .optional()
        .describe(
          "Preview camera: iso (default), front (straight-on south face), back, east, west or top (floor plan)",
        ),
      previewYaw: z
        .number()
        .min(0)
        .max(360)
        .optional()
        .describe(
          "Custom preview azimuth in degrees (0 = front/south face, 45 = iso, 90 = east, 180 = back, 270 = west); overrides previewView",
        ),
      verbose: z
        .boolean()
        .optional()
        .describe(
          "Return full job details (skip/invalid samples, logs, worldSample, op samples); default false keeps the response small",
        ),
      previewHtml: z
        .boolean()
        .optional()
        .describe(
          'With mode:"preview", also write a self-contained three.js HTML viewer to a temp file and return its path (for humans; the AI should use the PNG)',
        ),
      scriptTimeoutSeconds: z.number().int().min(1).max(60).optional().describe("Sandbox execution limit (default 20)"),
      jobTimeoutSeconds: z.number().int().min(1).max(1800).optional().describe("How long to wait for placement (default 180)"),
      maxOps: z.number().int().min(1).max(2_000_000).optional().describe("Block operation cap (default 500000)"),
      autoState: z
        .boolean()
        .optional()
        .describe(
          "Fill layout-dependent states (stair shapes, fence/wall/pane connections, gate in_wall) before preview or placement (default true). Explicit properties are never overwritten.",
        ),
      previewFocus: z
        .object({
          from: z.tuple([z.number().int(), z.number().int(), z.number().int()]),
          to: z.tuple([z.number().int(), z.number().int(), z.number().int()]),
        })
        .optional()
        .describe('With mode:"preview", render and frame only this region (useful for inspecting fine details)'),
      previewContext: z
        .boolean()
        .optional()
        .describe(
          'With mode:"preview", fetch existing world blocks around the build and render them dimmed as context (default true; does not require op)',
        ),
      previewContextRadius: z
        .number()
        .int()
        .min(0)
        .max(32)
        .optional()
        .describe("Padding around the preview focus/bbox when previewContext is enabled (default 4)"),
      worldSample: z
        .object({
          heightmap: z
            .object({
              from: z.tuple([z.number().int(), z.number().int()]).describe("First corner [x,z]"),
              to: z.tuple([z.number().int(), z.number().int()]).describe("Opposite corner [x,z]"),
              heightmap: z
                .enum(["WORLD_SURFACE", "OCEAN_FLOOR", "MOTION_BLOCKING", "MOTION_BLOCKING_NO_LEAVES"])
                .optional()
                .describe("Heightmap type (default WORLD_SURFACE)"),
              includeTopBlock: z.boolean().optional().describe("Include the top block id per column (default true)"),
            })
            .optional()
            .describe(
              "Prefetch the surface heightmap (top non-air block; may be a tree canopy or water surface) and expose it " +
                "as world.height(x,z), world.topBlock(x,z), world.loaded(x,z). For foundation heights use worldSample.terrain instead",
            ),
          blocks: z
            .object({
              from: z.tuple([z.number().int(), z.number().int(), z.number().int()]).describe("First corner [x,y,z]"),
              to: z.tuple([z.number().int(), z.number().int(), z.number().int()]).describe("Opposite corner [x,y,z]"),
              includeAir: z.boolean().optional().describe("Include air cells in the sample (default false)"),
              limit: z
                .number()
                .int()
                .min(1)
                .max(262_144)
                .optional()
                .describe("Maximum returned cells (default 65536); a truncated sample is reported"),
              filter: z
                .union([z.string(), z.array(z.string())])
                .optional()
                .describe('Optional block id/prefix/state filter, e.g. "minecraft:oak_stairs[shape=outer_*]"'),
            })
            .optional()
            .describe(
              "Prefetch existing block states and expose world.getBlock(x,y,z), world.blocks(from,to), world.eachBlock(...) plus b.snapshotRegion",
            ),
          terrain: z
            .object({
              from: z.tuple([z.number().int(), z.number().int()]).describe("First corner [x,z]"),
              to: z.tuple([z.number().int(), z.number().int()]).describe("Opposite corner [x,z]"),
              step: z
                .number()
                .int()
                .min(1)
                .max(512)
                .optional()
                .describe("Sampling step; b.terrain.* requires 1. Omit to derive it from maxSamples"),
              maxSamples: z
                .number()
                .int()
                .min(64)
                .max(65_536)
                .optional()
                .describe("Cap on sampled columns (default 16384); also caps explicit steps"),
              includeBiome: z.boolean().optional().describe("Include biome ids (default true)"),
              maxScanDepth: z
                .number()
                .int()
                .min(16)
                .max(256)
                .optional()
                .describe("How far below the surface to search for ground (default 96)"),
            })
            .optional()
            .describe(
              "Prefetch ground below vegetation/fluids and expose world.groundY/surface/waterDepth/biome plus b.terrain.*",
            ),
        })
        .optional()
        .describe("Read world data before running the script; the sandbox itself stays synchronous"),
    },
    async handler(args) {
      try {
        const notReady = await ensureUsable(mod);
        if (notReady) {
          return errorResult(notReady);
        }
        const mode = args.mode ?? "place";
        const wantsPreview = mode === "preview";
        const wantsDryRun = mode === "dryRun";
        const wantsExport = mode === "export";
        if (args.previewHtml && !wantsPreview) {
          return errorResult('previewHtml requires mode:"preview".');
        }
        if (args.previewFocus && !wantsPreview) {
          return errorResult('previewFocus requires mode:"preview".');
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
        const player = await mod.getPlayerState();
        const readMode = wantsDryRun || wantsPreview || wantsExport;
        const exportFallsBack = (player.strategy ?? "none") === "none" && mode === "place";
        const worldError =
          readMode || exportFallsBack
            ? requireInWorld(player)
            : requireWorld(player);
        if (worldError) {
          return errorResult(worldError);
        }
        if (args.anchor) {
          const minY = player.minY ?? -64;
          const maxY = player.maxY ?? 319;
          if (args.anchor[1] < minY || args.anchor[1] > maxY) {
            return errorResult(
              `anchor Y ${args.anchor[1]} is outside the world height range ${minY}..${maxY}.`,
            );
          }
        }
        const palette = await mod.getPalette();
        const fetched = await fetchWorldSample(mod, args.worldSample);
        if ("error" in fetched) {
          return errorResult(fetched.error);
        }
        const { worldSample, sampleWarnings, blockSampleMeta, terrainSampleMeta } = fetched;
        let result;
        try {
          result = await runBuildScript(args.script, {
            player,
            palette,
            anchor: args.anchor,
            world: worldSample,
            timeoutMs: (args.scriptTimeoutSeconds ?? 20) * 1000,
            maxOps: args.maxOps ?? 500_000,
            autoState: args.autoState ?? true,
          });
        } catch (error) {
          return errorResult(`Script failed: ${(error as Error).message}`);
        }

        const worldMeta = worldSample
          ? {
              ...(worldSample.heightmap
                ? {
                    from: worldSample.heightmap.from,
                    to: worldSample.heightmap.to,
                    width: worldSample.heightmap.width,
                    depth: worldSample.heightmap.depth,
                  }
                : {}),
              ...(blockSampleMeta ? { blocks: blockSampleMeta } : {}),
              ...(terrainSampleMeta ? { terrain: terrainSampleMeta } : {}),
            }
          : undefined;
        return deliverBuildResult({
          mod,
          player,
          palette,
          result,
          worldMeta,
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
          jobTimeoutSeconds: args.jobTimeoutSeconds,
          exportLitematic: wantsExport,
          litematicName: args.litematicName,
          extraResponse: result.meta !== undefined ? { meta: result.meta } : undefined,
        });
      } catch (error) {
        return errorResult((error as Error).message);
      }
    },
  }),
  ];
}
