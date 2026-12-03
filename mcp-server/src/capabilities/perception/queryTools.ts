import { z } from "zod";
import type { ModClient } from "../../core/modClient.js";
import { analyzeTerrain, findFlatSites, terrainSampleFromResult, type FlatSite } from "../build/terrain.js";
import { defineTool, type ToolDefinition } from "../../shared/toolkit.js";
import { ensureUsable, errorResult, requireInWorld, textResult } from "../../shared/toolResults.js";
import type {
  BlockQueryResult,
  EntityQueryResult,
  HeightmapQueryResult,
  TerrainQueryResult,
} from "../../core/protocol.js";
import { MAX_TERRAFORM_SAMPLES } from "../build/terraform.js";
import { fetchTerrainSample } from "../build/worldSample.js";

export function queryToolDefinitions(mod: ModClient): ToolDefinition[] {
  return [
  defineTool({
    name: "query_blocks",
    title: "Query blocks",
    summary: "Read block states (and block entity SNBT) in a cuboid region.",
    description:
      "Read block states from an inclusive cuboid region. In singleplayer the integrated server is read (authoritative), " +
      "so results stay correct even when the client view is paused or stale. Air is skipped by default. " +
      "Returns matched/returned/truncated counts, per-block-id counts, and a list of hits capped by limit. " +
      "Set includeData:true to attach block entity SNBT (signs, banners, containers) for up to 64 hits. " +
      "Set compact:true to return a block table + integer cells instead of hit objects (large regions); " +
      "combine with summary:true for full-state counts. Filters accept ids, prefixes and state patterns " +
      'such as "minecraft:oak_stairs[shape=outer_*]". Volumes above 1,000,000 blocks are rejected; unloaded chunks are reported and skipped.',
    inputSchema: {
      from: z.tuple([z.number().int(), z.number().int(), z.number().int()]).describe("First corner [x,y,z]"),
      to: z.tuple([z.number().int(), z.number().int(), z.number().int()]).describe("Opposite corner [x,y,z]"),
      filter: z
        .union([z.string(), z.array(z.string())])
        .optional()
        .describe(
          'Block id, prefix pattern ending in "*", or state pattern, e.g. "minecraft:oak_*" or "minecraft:oak_stairs[facing=north,shape=outer_*]"',
        ),
      skipAir: z.boolean().optional().describe("Skip air blocks (default true)"),
      limit: z.number().int().min(1).max(262_144).optional().describe("Maximum hits/cells to return (default 1000)"),
      summary: z.boolean().optional().describe("Include per-block-id counts (top 100) and per-state counts (top 100)"),
      compact: z
        .boolean()
        .optional()
        .describe("Return a compact block table + [x,y,z,index] cells; recommended for large regions"),
      includeData: z
        .boolean()
        .optional()
        .describe("Attach block entity SNBT to hits (up to 64 block entities, 4 KiB each; ignored when compact:true)"),
    },
    async handler(args) {
      try {
        const notReady = await ensureUsable(mod);
        if (notReady) {
          return errorResult(notReady);
        }
        const player = await mod.getPlayerState();
        const worldError = requireInWorld(player);
        if (worldError) {
          return errorResult(worldError);
        }
        const result = (await mod.worldQuery({ kind: "blocks", ...args })) as BlockQueryResult;
        const hints: string[] = [];
        if (result.compact) {
          hints.push(
            "compact:true returns blockTable + [x,y,z,index] cells; block entity data is omitted. Use summary:true for state counts.",
          );
        }
        if (result.truncated) {
          hints.push(
            `Only ${result.returned} of ${result.matched} matches were returned; narrow the region or add filters.`,
          );
        }
        if (result.unloadedChunks > 0) {
          hints.push(`${result.unloadedChunks} unloaded chunk(s) were skipped.`);
        }
        if (result.jobActive) {
          hints.push("A build job is running; the result may include a partial build.");
        }
        if (result.source === "client") {
          hints.push("Read from the client world because the integrated server was unavailable.");
        }
        if (result.includeData) {
          if ((result.dataIncluded ?? 0) === 0) {
            hints.push("includeData was requested but none of the returned blocks had block entity data.");
          } else if (result.dataTruncated) {
            hints.push("Block entity data was limited to the first 64 hits; narrow the region for more.");
          }
        }
        const response = hints.length > 0 ? { ...result, hint: hints.join(" ") } : result;
        return textResult(response);
      } catch (error) {
        return errorResult((error as Error).message);
      }
    },
  }),

  defineTool({
    name: "query_entities",
    title: "Query entities",
    summary: "Read decoration entities (item frames, armor stands, paintings) in a cuboid region.",
    description:
      "Read decoration entities (item frames, armor stands, paintings, …) inside an inclusive cuboid region. " +
      "In singleplayer the integrated server is read (authoritative). Returns type, uuid, position, yaw/pitch " +
      "and optional SNBT (includeNbt). Use this to verify spawned decorations and their data.",
    inputSchema: {
      from: z.tuple([z.number().int(), z.number().int(), z.number().int()]).describe("First corner [x,y,z]"),
      to: z.tuple([z.number().int(), z.number().int(), z.number().int()]).describe("Opposite corner [x,y,z]"),
      type: z.string().optional().describe('Optional entity type filter, e.g. "minecraft:item_frame"'),
      includeNbt: z.boolean().optional().describe("Include entity SNBT (up to 4 KiB each)"),
      limit: z.number().int().min(1).max(500).optional().describe("Maximum entities to return (default 100)"),
    },
    async handler(args) {
      try {
        const notReady = await ensureUsable(mod);
        if (notReady) {
          return errorResult(notReady);
        }
        const player = await mod.getPlayerState();
        const worldError = requireInWorld(player);
        if (worldError) {
          return errorResult(worldError);
        }
        const result = (await mod.worldQuery({
          kind: "entities",
          from: args.from,
          to: args.to,
          entityType: args.type,
          includeNbt: args.includeNbt,
          limit: args.limit,
        })) as EntityQueryResult;
        const hints: string[] = [];
        if (result.truncated) {
          hints.push(
            `Only ${result.returned} of ${result.matched} matching entities were returned; raise limit or narrow the region.`,
          );
        }
        if (result.unloadedChunks > 0) {
          hints.push(`${result.unloadedChunks} unloaded chunk(s) were skipped.`);
        }
        if (result.jobActive) {
          hints.push("A build job is running; the result may include a partial build.");
        }
        if (result.source === "client") {
          hints.push("Read from the client world because the integrated server was unavailable.");
        }
        const response = hints.length > 0 ? { ...result, hint: hints.join(" ") } : result;
        return textResult(response);
      } catch (error) {
        return errorResult((error as Error).message);
      }
    },
  }),

  defineTool({
    name: "get_heightmap",
    title: "Get heightmap",
    summary: "Per-column surface height, or ground below vegetation/water with ground:true.",
    description:
      "Read a per-column height for an inclusive X/Z rectangle. In singleplayer the integrated server is read " +
      "(authoritative); unloaded columns are null. Two semantics: by default the SURFACE height (vanilla heightmap — " +
      "the top non-air block, which may be a tree canopy or the water surface; place ground-level structures at " +
      "ys + 1). With ground:true the GROUND height below vegetation, snow layers and fluids (what inspect_terrain " +
      "and edit_terrain use) — pass ground:true for foundation heights; regions above 65,536 columns are rejected " +
      "there (surface mode allows 16,384). For aggregate terrain statistics or flat-site search use inspect_terrain.",
    inputSchema: {
      from: z.tuple([z.number().int(), z.number().int()]).describe("First corner [x,z]"),
      to: z.tuple([z.number().int(), z.number().int()]).describe("Opposite corner [x,z]"),
      ground: z
        .boolean()
        .optional()
        .describe(
          "Return the ground Y below vegetation, snow and fluids (foundation heights) instead of the surface height. " +
            "Cannot be combined with the heightmap type. Max 65,536 columns",
        ),
      heightmap: z
        .enum(["WORLD_SURFACE", "OCEAN_FLOOR", "MOTION_BLOCKING", "MOTION_BLOCKING_NO_LEAVES"])
        .optional()
        .describe("Surface mode only: heightmap type (default WORLD_SURFACE)"),
      includeTopBlock: z.boolean().optional().describe("Include the top/ground block id per column (default true)"),
    },
    async handler(args) {
      try {
        const notReady = await ensureUsable(mod);
        if (notReady) {
          return errorResult(notReady);
        }
        const player = await mod.getPlayerState();
        const worldError = requireInWorld(player);
        if (worldError) {
          return errorResult(worldError);
        }
        const hints: string[] = [];
        if (args.ground) {
          if (args.heightmap) {
            return errorResult("heightmap types apply to surface mode only; omit heightmap when ground:true.");
          }
          const x1 = Math.min(args.from[0], args.to[0]);
          const x2 = Math.max(args.from[0], args.to[0]);
          const z1 = Math.min(args.from[1], args.to[1]);
          const z2 = Math.max(args.from[1], args.to[1]);
          const columns = (x2 - x1 + 1) * (z2 - z1 + 1);
          if (columns > MAX_TERRAFORM_SAMPLES) {
            return errorResult(
              `Ground mode samples ${columns} columns; maximum is ${MAX_TERRAFORM_SAMPLES}. ` +
                "Narrow the region, or use inspect_terrain for aggregate statistics and site search.",
            );
          }
          const fetchedTerrain = await fetchTerrainSample(
            mod,
            {
              from: args.from,
              to: args.to,
              step: 1,
              maxSamples: MAX_TERRAFORM_SAMPLES,
              includeBiome: false,
            },
            "Ground heightmap failed",
          );
          if ("error" in fetchedTerrain) {
            return errorResult(fetchedTerrain.error);
          }
          const sample = fetchedTerrain.sample;
          const result = fetchedTerrain.result;
          const numeric = sample.groundY.filter((value): value is number => typeof value === "number");
          const includeTopBlock = args.includeTopBlock ?? true;
          const response: Record<string, unknown> = {
            kind: "heightmap",
            semantic: "ground",
            from: sample.from,
            to: sample.to,
            width: sample.width,
            depth: sample.depth,
            step: sample.step,
            minTopY: numeric.length > 0 ? Math.min(...numeric) : null,
            maxTopY: numeric.length > 0 ? Math.max(...numeric) : null,
            ys: sample.groundY,
            coverage: sample.coverage ?? null,
            dimension: result.dimension,
            source: result.source,
            authoritative: result.authoritative,
            jobActive: result.jobActive,
          };
          if (includeTopBlock) {
            response.blocks = sample.surface.map((index) =>
              index === null || index === undefined ? null : sample.blockTable[index] ?? null,
            );
          }
          if (result.jobActive) {
            hints.push("A build job is running; the result may include a partial build.");
          }
          if (result.source === "client") {
            hints.push("Read from the client world because the integrated server was unavailable.");
          }
          if (sample.coverage && sample.coverage.noGroundColumns > 0) {
            hints.push(
              `${sample.coverage.noGroundColumns} column(s) had no solid ground within the scan depth; they are null.`,
            );
          }
          if (hints.length > 0) {
            response.hint = hints.join(" ");
          }
          return textResult(response);
        }
        const result = (await mod.worldQuery({
          kind: "heightmap",
          from: args.from,
          to: args.to,
          ...(args.heightmap ? { heightmap: args.heightmap } : {}),
          ...(args.includeTopBlock !== undefined ? { includeTopBlock: args.includeTopBlock } : {}),
        })) as HeightmapQueryResult;
        if (result.unloadedChunks > 0) {
          hints.push(`${result.unloadedChunks} unloaded chunk(s) were skipped; those columns are null.`);
        }
        if (result.jobActive) {
          hints.push("A build job is running; the result may include a partial build.");
        }
        if (result.source === "client") {
          hints.push("Read from the client world because the integrated server was unavailable.");
        }
        const response = hints.length > 0 ? { ...result, hint: hints.join(" ") } : result;
        return textResult(response);
      } catch (error) {
        return errorResult((error as Error).message);
      }
    },
  }),

  defineTool({
    name: "inspect_terrain",
    title: "Inspect terrain",
    summary: "Terrain report: heights, slope, water, biomes and flat-site search.",
    description:
      "Analyze terrain in an inclusive X/Z region and optionally find flat build sites. " +
      "Ground is the top solid block below vegetation, snow layers and fluids (a heuristic; roofs/platforms count as ground). " +
      "Returns height statistics, slope/flatness, surface-material and biome histograms, water depth and vegetation clearance. " +
      "Pass site:{width,depth,tolerance,...} to rank non-overlapping flat sites with cut/fill estimates and a suggested ground Y. " +
      "Large regions are sampled at an automatic step; coarse results are marked. " +
      "Use this before edit_terrain or run_build_script with worldSample.terrain. Only loaded chunks are read.",
    inputSchema: {
      from: z.tuple([z.number().int(), z.number().int()]).describe("First corner [x,z]"),
      to: z.tuple([z.number().int(), z.number().int()]).describe("Opposite corner [x,z]"),
      maxSamples: z
        .number()
        .int()
        .min(64)
        .max(65_536)
        .optional()
        .describe(
          "Approximate maximum sampled columns; larger areas are sampled at an automatic step (default 16384, or 65536 when site search is requested)",
        ),
      includeBiome: z.boolean().optional().describe("Include biome histogram (default true)"),
      includeSurfaceColors: z
        .boolean()
        .optional()
        .describe("Attach palette hex/category to surface materials (default false)"),
      site: z
        .object({
          width: z.number().int().min(1).max(256).optional().describe("Site width in blocks (default 16)"),
          depth: z.number().int().min(1).max(256).optional().describe("Site depth in blocks (default 16)"),
          tolerance: z
            .number()
            .int()
            .min(0)
            .max(64)
            .optional()
            .describe("Maximum ground-height range inside a site (default 2)"),
          maxWater: z.number().min(0).max(1).optional().describe("Maximum water-column fraction (default 0)"),
          maxWaterDepth: z
            .number()
            .min(0)
            .max(256)
            .optional()
            .describe("Maximum water depth in a site (default 0)"),
          maxVegetation: z
            .number()
            .min(0)
            .max(1)
            .optional()
            .describe("Maximum tall-vegetation fraction (default 0.25)"),
          vegetationThreshold: z
            .number()
            .int()
            .min(0)
            .max(64)
            .optional()
            .describe("Clearance above this counts as tall vegetation (default 2)"),
          near: z
            .tuple([z.number().int(), z.number().int()])
            .optional()
            .describe("Rank sites by distance to this [x,z]; defaults to the player"),
          limit: z.number().int().min(1).max(16).optional().describe("Maximum sites (default 4)"),
          target: z
            .enum(["mean", "median", "min", "max"])
            .optional()
            .describe("How the suggested ground Y is derived (default median)"),
        })
        .optional()
        .describe("Search for flat build sites inside the inspected region"),
    },
    async handler(args) {
      try {
        const notReady = await ensureUsable(mod);
        if (notReady) {
          return errorResult(notReady);
        }
        const player = await mod.getPlayerState();
        const worldError = requireInWorld(player);
        if (worldError) {
          return errorResult(worldError);
        }
        const site = args.site;
        const maxSamples = args.maxSamples ?? (site ? 65_536 : 16_384);
        const query = await mod.worldQuery(
          {
            kind: "terrain",
            from: args.from,
            to: args.to,
            maxSamples,
            includeBiome: args.includeBiome ?? true,
          },
          60_000,
        );
        if (query.kind !== "terrain") {
          return errorResult("The mod returned an unexpected query result.");
        }
        const result = query as TerrainQueryResult;
        const sample = terrainSampleFromResult(result);

        let surfaceColors: Map<string, { hex?: string; category?: string }> | undefined;
        let paletteWarning: string | null = null;
        if (args.includeSurfaceColors) {
          try {
            const palette = await mod.getPalette();
            surfaceColors = new Map(
              palette.blocks.map((entry) => [entry.id, { hex: entry.hex, category: entry.category }]),
            );
          } catch (error) {
            paletteWarning = `Surface colors are unavailable: ${(error as Error).message}`;
          }
        }

        const analysis = analyzeTerrain(sample, {
          flatTolerance: 1,
          vegetationThreshold: site?.vegetationThreshold ?? 2,
          surfaceColors,
        });
        let sites: FlatSite[] | null = null;
        if (site) {
          const playerX = typeof player.x === "number" ? Math.round(player.x) : null;
          const playerZ = typeof player.z === "number" ? Math.round(player.z) : null;
          const playerInside = playerX !== null && playerZ !== null
            && playerX >= sample.from[0] && playerX <= sample.to[0]
            && playerZ >= sample.from[1] && playerZ <= sample.to[1];
          const near = site.near
            ?? (playerInside && playerX !== null && playerZ !== null
              ? [playerX, playerZ] as [number, number]
              : [
                  Math.floor((sample.from[0] + sample.to[0]) / 2),
                  Math.floor((sample.from[1] + sample.to[1]) / 2),
                ] as [number, number]);
          sites = findFlatSites(sample, {
            width: site.width ?? 16,
            depth: site.depth ?? 16,
            tolerance: site.tolerance ?? 2,
            maxWater: site.maxWater ?? 0,
            maxWaterDepth: site.maxWaterDepth ?? 0,
            maxVegetation: site.maxVegetation ?? 0.25,
            vegetationThreshold: site.vegetationThreshold ?? 2,
            near,
            limit: site.limit ?? 4,
            target: site.target ?? "median",
          });
        }

        const warnings = analysis.warnings.map((warning) => warning.message);
        if (paletteWarning) {
          warnings.push(paletteWarning);
        }
        if (result.source === "client") {
          warnings.push(
            "Multiplayer: terrain was read from the client world; unloaded or stale chunks may be missing.",
          );
        }
        if (result.jobActive) {
          warnings.push("A build job is running; the terrain snapshot may include a partial build.");
        }
        const hints: string[] = [];
        if (sample.step > 1) {
          hints.push("Increase maxSamples or narrow the region for an exact column-level report.");
        }
        if (site && sites && sites.length === 0) {
          hints.push(
            "No site matched. Increase tolerance, shrink width/depth, or allow some water/vegetation.",
          );
        }
        if (site && sites && sites.length > 0) {
          const first = sites[0];
          hints.push(
            `Run edit_terrain with operation:"flatten", from:${JSON.stringify(first.from)}, ` +
              `to:${JSON.stringify(first.to)}, y:${first.suggestedGroundY}, mode:"dryRun" to preview the cut/fill.`,
          );
        }

        return textResult({
          kind: "terrainReport",
          dimension: result.dimension,
          source: result.source,
          authoritative: result.authoritative,
          jobActive: result.jobActive,
          region: {
            from: sample.from,
            to: sample.to,
            step: sample.step,
            width: sample.width,
            depth: sample.depth,
            samples: result.samples,
            sampledTo: result.sampledTo,
            requestedColumns: result.requestedColumns,
          },
          coverage: analysis.coverage,
          height: analysis.height,
          slope: analysis.slope,
          water: analysis.water,
          vegetation: analysis.vegetation,
          surfaces: analysis.surfaces,
          biomes: analysis.biomes,
          sites,
          warnings,
          ...(hints.length > 0 ? { hint: hints.join(" ") } : {}),
        });
      } catch (error) {
        return errorResult(`inspect_terrain failed: ${(error as Error).message}`);
      }
    },
  }),
  ];
}
