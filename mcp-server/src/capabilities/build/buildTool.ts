import { z } from "zod";
import type { ModClient } from "../../core/modClient.js";
import { runBuildScript } from "./sandbox.js";
import { defineTool, type ToolDefinition } from "../../shared/toolkit.js";
import { ensureUsable, errorResult, requireInWorld, requireWorld } from "../../shared/toolResults.js";
import { deliverBuildResult } from "./delivery.js";
import { fetchWorldSample } from "./worldSample.js";
import { loadPrefabFile } from "./prefab.js";
import type { PrefabData } from "../../core/domain.js";
import { ProjectService } from "./project/service.js";

const modulePatchSchema = z.union([
  z.string(),
  z.object({
    code: z.string().optional(),
    enabled: z.boolean().optional(),
    order: z.number().int().optional(),
  }),
  z.null(),
]);

export function buildToolDefinitions(mod: ModClient): ToolDefinition[] {
  const projectService = new ProjectService();
  return [
  defineTool({
    name: "run_build_script",
    title: "Run building script",
    audience: "creative",
    summary: "Run one-shot or stateful modular JS build scripts with revisions, baselines, diff previews, and incremental world sync.",
    description:
      "Place, preview, dry-run, or export Minecraft builds using JavaScript (globals: b, mat, palette, player, world, params, rng/noise2/noise3/fbm2, THREE; see get_scripting_guide). " +
      "Pass 'project' for stateful multi-turn builds with named modules, revisions, baselines, diff previews, and baseline-restoring incremental world sync.",
    inputSchema: {
      script: z.string().optional().describe("JavaScript build script (required without project; updates 'main' module when project is set)"),
      project: z.string().optional().describe("Project id for stateful iterative builds (persisted on disk)"),
      action: z
        .enum(["iterate", "apply", "inspect", "checkout", "baseline", "diff", "teardown", "list", "delete"])
        .optional()
        .describe("Project action (default iterate when project is set; list does not require project)"),
      params: z
        .record(z.string(), z.unknown())
        .optional()
        .describe("Project params merged into global params (null deletes a key)"),
      replaceParams: z.boolean().optional().describe("Replace project params instead of merging (default false)"),
      prelude: z.string().optional().describe("Shared JS prelude executed before all project modules"),
      modules: z
        .record(z.string(), modulePatchSchema)
        .optional()
        .describe("Named project modules to add/update/toggle/order (null deletes a module)"),
      note: z.string().optional().describe("Revision note describing this iteration"),
      rev: z.number().int().min(1).optional().describe("Target revision number (apply/inspect/checkout/baseline/diff)"),
      fromRev: z.number().int().min(1).optional().describe("Base revision to branch from in iterate (default headRev)"),
      baseline: z.string().optional().describe("Named baseline tag to set (iterate/baseline) or target (checkout/apply/inspect)"),
      compareTo: z
        .union([z.number().int().min(1), z.string()])
        .optional()
        .describe('Diff/preview comparison target: "applied", "previous", revision number, or baseline name'),
      onlyModules: z
        .array(z.string())
        .optional()
        .describe('Filter mode:"preview" output to specific module names'),
      module: z.string().optional().describe('Specific module name to include code for in action:"inspect"'),
      includeCode: z.boolean().optional().describe('Include full module and prelude source in action:"inspect" (default false)'),
      mode: z
        .enum(["place", "dryRun", "preview", "export"])
        .optional()
        .describe("Delivery mode (default place); auto-exports .litematic if placement is not permitted"),
      anchor: z
        .tuple([z.number().int(), z.number().int(), z.number().int()])
        .optional()
        .describe("Explicit build origin [x,y,z] for b.origin(); pass this to keep the build independent of the player's position"),
      litematicName: z
        .string()
        .optional()
        .describe('Output filename for mode:"export"'),
      previewSize: z
        .number()
        .int()
        .min(128)
        .max(2048)
        .optional()
        .describe("Preview PNG size in px (default 768)"),
      previewView: z
        .enum(["iso", "front", "back", "east", "west", "top"])
        .optional()
        .describe("Preview camera angle (default iso)"),
      previewYaw: z
        .number()
        .min(0)
        .max(360)
        .optional()
        .describe("Custom preview azimuth in degrees (0=south, 45=iso); overrides previewView"),
      verbose: z
        .boolean()
        .optional()
        .describe("Include full samples and logs (default false)"),
      previewHtml: z
        .boolean()
        .optional()
        .describe('With mode:"preview", also write an interactive HTML viewer'),
      scriptTimeoutSeconds: z.number().int().min(1).max(60).optional().describe("Script timeout in seconds (default 20)"),
      jobTimeoutSeconds: z.number().int().min(1).max(1800).optional().describe("Placement timeout in seconds (default 180)"),
      maxOps: z.number().int().min(1).max(2_000_000).optional().describe("Max block ops (default 500000)"),
      autoState: z
        .boolean()
        .optional()
        .describe("Auto-connect stairs/fences/walls/panes (default true)"),
      repairBoundary: z
        .boolean()
        .optional()
        .describe("Also repair existing neighbor stair/fence/wall/pane states 1 block outside edits (requires worldSample.blocks)"),
      previewFocus: z
        .object({
          from: z.tuple([z.number().int(), z.number().int(), z.number().int()]),
          to: z.tuple([z.number().int(), z.number().int(), z.number().int()]),
        })
        .optional()
        .describe('Sub-region to frame in mode:"preview"'),
      previewContext: z
        .boolean()
        .optional()
        .describe('Render surrounding world blocks dimmed in mode:"preview" (default true)'),
      previewContextRadius: z
        .number()
        .int()
        .min(0)
        .max(32)
        .optional()
        .describe("Context padding in blocks (default 4)"),
      previewDiff: z
        .enum(["none", "highlight", "only"])
        .optional()
        .describe('Diff highlight mode in mode:"preview" (green=added, amber=replaced, red=removed)'),
      previewClip: z
        .object({
          axis: z.enum(["x", "y", "z"]),
          min: z.number().int().optional(),
          max: z.number().int().optional(),
        })
        .optional()
        .describe('Section cut clip plane in mode:"preview"'),
      worldSample: z
        .object({
          heightmap: z
            .object({
              from: z.tuple([z.number().int(), z.number().int()]).describe("Start [x,z]"),
              to: z.tuple([z.number().int(), z.number().int()]).describe("End [x,z]"),
              heightmap: z
                .enum(["WORLD_SURFACE", "OCEAN_FLOOR", "MOTION_BLOCKING", "MOTION_BLOCKING_NO_LEAVES"])
                .optional()
                .describe("Default WORLD_SURFACE"),
              includeTopBlock: z.boolean().optional().describe("Default true"),
            })
            .optional()
            .describe("Prefetch surface heightmap as world.height/topBlock/loaded"),
          blocks: z
            .object({
              from: z.tuple([z.number().int(), z.number().int(), z.number().int()]).describe("Start [x,y,z]"),
              to: z.tuple([z.number().int(), z.number().int(), z.number().int()]).describe("End [x,y,z]"),
              includeAir: z.boolean().optional().describe("Default false"),
              includeBlockEntities: z
                .boolean()
                .optional()
                .describe("Track block entities for overwrite protection (default true)"),
              limit: z
                .number()
                .int()
                .min(1)
                .max(262_144)
                .optional()
                .describe("Max cells (default 65536)"),
              filter: z
                .union([z.string(), z.array(z.string())])
                .optional()
                .describe("Block id, prefix*, or state filter"),
            })
            .optional()
            .describe("Prefetch blocks as world.getBlock/blocks/eachBlock and b.snapshotRegion"),
          terrain: z
            .object({
              from: z.tuple([z.number().int(), z.number().int()]).describe("Start [x,z]"),
              to: z.tuple([z.number().int(), z.number().int()]).describe("End [x,z]"),
              step: z
                .number()
                .int()
                .min(1)
                .max(512)
                .optional()
                .describe("Sample step (b.terrain.* requires 1)"),
              maxSamples: z
                .number()
                .int()
                .min(64)
                .max(65_536)
                .optional()
                .describe("Max columns (default 16384)"),
              includeBiome: z.boolean().optional().describe("Default true"),
              maxScanDepth: z
                .number()
                .int()
                .min(16)
                .max(256)
                .optional()
                .describe("Max scan depth below surface (default 96)"),
              includeLayers: z
                .boolean()
                .optional()
                .describe("Detect multi-layer surfaces (overhangs, caves, bridges; default false)"),
              maxLayers: z
                .number()
                .int()
                .min(1)
                .max(8)
                .optional()
                .describe("Max surface layers per column when includeLayers:true (default 4)"),
            })
            .optional()
            .describe("Prefetch ground data as world.groundY/surface/waterDepth/biome and b.terrain.*"),
        })
        .optional()
        .describe("Prefetch world data for the script"),
      prefabs: z
        .record(z.string(), z.string())
        .optional()
        .describe("Import local .nbt / .litematic files as named prefabs for b.placePrefab(name, pos, opts)"),
    },
    async handler(args) {
      try {
        if (args.action === "list" || args.action === "inspect" || args.action === "baseline" || args.action === "delete") {
          return await projectService.handle(mod, args);
        }
        const notReady = await ensureUsable(mod);
        if (notReady) {
          return errorResult(notReady);
        }
        if (args.project !== undefined || args.action !== undefined) {
          return await projectService.handle(mod, args);
        }
        if (!args.script) {
          return errorResult("Missing 'script' (or pass 'project' for stateful iterative builds).");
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
        if (args.previewDiff !== undefined && !wantsPreview) {
          return errorResult('previewDiff requires mode:"preview".');
        }
        if (args.previewClip !== undefined && !wantsPreview) {
          return errorResult('previewClip requires mode:"preview".');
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
        let loadedPrefabs: Record<string, PrefabData> | undefined;
        if (args.prefabs && Object.keys(args.prefabs).length > 0) {
          loadedPrefabs = {};
          for (const [alias, filePath] of Object.entries(args.prefabs)) {
            try {
              loadedPrefabs[alias] = loadPrefabFile(filePath, alias);
            } catch (error) {
              return errorResult(`Failed to load prefab '${alias}' (${filePath}): ${(error as Error).message}`);
            }
          }
        }
        let result;
        try {
          result = await runBuildScript(args.script, {
            player,
            palette,
            anchor: args.anchor,
            world: worldSample,
            prefabs: loadedPrefabs,
            timeoutMs: (args.scriptTimeoutSeconds ?? 20) * 1000,
            maxOps: args.maxOps ?? 500_000,
            autoState: args.autoState ?? true,
            repairBoundary: args.repairBoundary ?? false,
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
                diff: args.previewDiff,
                clip: args.previewClip,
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
