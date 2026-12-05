import { z } from "zod";
import type { ModClient } from "../../core/modClient.js";
import { analyzeTerrain, findFlatSites, terrainSampleFromResult, type FlatSite } from "../build/terrain.js";
import { defineTool, type ToolDefinition } from "../../shared/toolkit.js";
import { ensureUsable, errorResult, requireInWorld, textResult } from "../../shared/toolResults.js";
import type {
  BlockQueryResult,
  EntityQueryResult,
  SpaceCavitiesQueryResult,
  SpaceRadarQueryResult,
  TerrainQueryResult,
} from "../../core/protocol.js";
import { formatCuboidView, mergeCuboids } from "./spatial/cuboidMerge.js";
import { renderAsciiSlices } from "./spatial/asciiSlices.js";
import { renderTerrainAsciiMap } from "./spatial/terrainMap.js";
import { formatSpaceCavities, formatSpaceRadar } from "./spatial/spaceFormat.js";
import { analyzeStructure, formatStructureAnalysis } from "./spatial/structureAnalysis.js";

const COMPACT_FETCH_LIMIT = 262_144;

function collectBlockHints(result: BlockQueryResult): string[] {
  const hints: string[] = [];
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
  return hints;
}

export function queryToolDefinitions(mod: ModClient): ToolDefinition[] {
  return [
  defineTool({
    name: "query_blocks",
    title: "Query blocks",
    summary: "Inspect blocks as 3D cuboid boxes, 2D ASCII slices, counts summary, or raw hits with SNBT.",
    description:
      'Inspect blocks in an inclusive cuboid region. Views: "boxes" (default, 3D cuboid primitives), ' +
      '"slices" (2D ASCII plan/cross-sections), "structure" (floors, facades, openings, part materials), ' +
      '"summary" (block/state counts only), or "raw" (per-block hits + optional block entity SNBT).',
    inputSchema: {
      from: z.tuple([z.number().int(), z.number().int(), z.number().int()]).describe("Start [x,y,z]"),
      to: z.tuple([z.number().int(), z.number().int(), z.number().int()]).describe("End [x,y,z]"),
      view: z
        .enum(["boxes", "slices", "structure", "summary", "raw"])
        .optional()
        .describe('Output representation (default "boxes", or "raw" when includeData:true)'),
      filter: z
        .union([z.string(), z.array(z.string())])
        .optional()
        .describe('Block id, prefix*, or state filter, e.g. "minecraft:oak_stairs[shape=outer_*]"'),
      skipAir: z.boolean().optional().describe("Skip air (default true)"),
      simplifyState: z
        .boolean()
        .optional()
        .describe("Strip block state properties to merge more (default false for boxes, true for slices)"),
      axis: z
        .enum(["y", "x", "z"])
        .optional()
        .describe('Slice axis for view:"slices" (default "y" horizontal plan)'),
      stride: z
        .number()
        .int()
        .min(1)
        .max(16)
        .optional()
        .describe('Grid step for view:"slices" (auto if omitted)'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(COMPACT_FETCH_LIMIT)
        .optional()
        .describe("Max hits (raw: 1000), primitives (boxes: 250), or slice groups (slices: 32)"),
      includeData: z
        .boolean()
        .optional()
        .describe('Attach block entity SNBT (up to 64 hits; requires view:"raw")'),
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

        const view = args.view ?? (args.includeData ? "raw" : "boxes");
        if (args.includeData && view !== "raw") {
          return errorResult('includeData is only supported with view:"raw".');
        }

        if (view === "summary") {
          const result = (await mod.worldQuery({
            kind: "blocks",
            from: args.from,
            to: args.to,
            filter: args.filter,
            skipAir: args.skipAir,
            compact: true,
            summary: true,
            limit: 0,
          })) as BlockQueryResult;
          const hints = collectBlockHints({ ...result, truncated: false });
          return textResult({
            kind: "blockSummary",
            from: result.from,
            to: result.to,
            dimension: result.dimension,
            scanned: result.scanned,
            matched: result.matched,
            distinct: result.distinct,
            counts: result.counts,
            states: result.states,
            ...(hints.length > 0 ? { hint: hints.join(" ") } : {}),
          });
        }

        if (view === "boxes" || view === "slices" || view === "structure") {
          const result = (await mod.worldQuery({
            kind: "blocks",
            from: args.from,
            to: args.to,
            filter: args.filter,
            skipAir: args.skipAir,
            compact: true,
            limit: COMPACT_FETCH_LIMIT,
          })) as BlockQueryResult;
          const hints = collectBlockHints(result);
          const blockTable = result.blockTable ?? [];
          const cells = result.cells ?? [];

          if (view === "structure") {
            const analysis = analyzeStructure({
              from: result.from,
              to: result.to,
              blockTable,
              cells,
            });
            return textResult({
              kind: "structureAnalysis",
              summary: formatStructureAnalysis(analysis),
              ...analysis,
              ...(hints.length > 0 ? { hint: hints.join(" ") } : {}),
            });
          }

          let body: string;
          if (view === "boxes") {
            const merged = mergeCuboids({
              from: result.from,
              to: result.to,
              blockTable,
              cells,
              simplifyState: args.simplifyState ?? false,
              maxPrimitives: args.limit ?? 250,
            });
            body = formatCuboidView(result.from, result.to, merged);
          } else {
            const playerPos: [number, number, number] | undefined =
              typeof player.x === "number" && typeof player.y === "number" && typeof player.z === "number"
                ? [player.x, player.y, player.z]
                : undefined;
            const sliced = renderAsciiSlices({
              from: result.from,
              to: result.to,
              blockTable,
              cells,
              axis: args.axis ?? "y",
              stride: args.stride,
              simplifyState: args.simplifyState ?? true,
              playerPos,
              maxLayers: args.limit ?? 32,
            });
            body = sliced.text;
          }

          if (hints.length > 0) {
            body += `\n# Note: ${hints.join(" ")}`;
          }
          return textResult(body);
        }

        // view === "raw"
        const result = (await mod.worldQuery({
          kind: "blocks",
          from: args.from,
          to: args.to,
          filter: args.filter,
          skipAir: args.skipAir,
          limit: args.limit,
          includeData: args.includeData,
          compact: false,
        })) as BlockQueryResult;
        const hints = collectBlockHints(result);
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
    summary: "Scan nearby living entities by radius or query entities (incl. decor) in a cuboid region.",
    description:
      "Query entities either around the player by radius (default: living mobs/animals/players with health and hostility) " +
      "or in an inclusive cuboid region with from/to (including decoration entities like item frames, armor stands, paintings).",
    inputSchema: {
      radius: z
        .number()
        .int()
        .min(4)
        .max(96)
        .optional()
        .describe("Radius mode: search radius around player (default 32 when from/to omitted)"),
      from: z
        .tuple([z.number().int(), z.number().int(), z.number().int()])
        .optional()
        .describe("Region mode: start [x,y,z]"),
      to: z
        .tuple([z.number().int(), z.number().int(), z.number().int()])
        .optional()
        .describe("Region mode: end [x,y,z]"),
      type: z
        .string()
        .optional()
        .describe('Entity type or name filter, e.g. "zombie" or "minecraft:item_frame"'),
      includePlayers: z.boolean().optional().describe("Radius mode: include players (default true)"),
      includeNbt: z.boolean().optional().describe("Region mode: include entity SNBT"),
      limit: z
        .number()
        .int()
        .min(1)
        .max(500)
        .optional()
        .describe("Max entities (default 30 radius, 100 region)"),
    },
    async handler(args) {
      try {
        const notReady = await ensureUsable(mod);
        if (notReady) {
          return errorResult(notReady);
        }
        if ((args.from !== undefined) !== (args.to !== undefined)) {
          return errorResult("provide both 'from' and 'to' for region mode, or omit both for radius scan");
        }
        if (args.from !== undefined && args.to !== undefined) {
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
        }
        const scanPayload: Record<string, unknown> = { op: "scan" };
        if (args.radius !== undefined) {
          scanPayload.radius = args.radius;
        }
        if (args.type !== undefined) {
          scanPayload.type = args.type;
        }
        if (args.limit !== undefined) {
          scanPayload.limit = Math.min(args.limit, 100);
        }
        if (args.includePlayers !== undefined) {
          scanPayload.includePlayers = args.includePlayers;
        }
        const result = await mod.survival(scanPayload, 20000);
        return textResult(result);
      } catch (error) {
        return errorResult((error as Error).message);
      }
    },
  }),

  defineTool({
    name: "inspect_terrain",
    title: "Inspect terrain",
    summary: "Terrain report with 2D ASCII landform/elevation maps, heights, slope, water, biomes, and flat-site search.",
    description:
      "Analyze terrain height, slope, surfaces, water, vegetation, biomes, and 2D ASCII landform/elevation maps in an X/Z region, with optional flat-site search.",
    inputSchema: {
      from: z.tuple([z.number().int(), z.number().int()]).describe("Start [x,z]"),
      to: z.tuple([z.number().int(), z.number().int()]).describe("End [x,z]"),
      mapSize: z
        .number()
        .int()
        .min(0)
        .max(32)
        .optional()
        .describe("ASCII landform/elevation map grid size (default 16; 0 to omit)"),
      maxSamples: z
        .number()
        .int()
        .min(64)
        .max(65_536)
        .optional()
        .describe("Max sampled columns (default 16384, or 65536 with site)"),
      includeBiome: z.boolean().optional().describe("Include biome histogram (default true)"),
      includeSurfaceColors: z.boolean().optional().describe("Include palette colours for surfaces (default false)"),
      site: z
        .object({
          width: z.number().int().min(1).max(256).optional().describe("Width (default 16)"),
          depth: z.number().int().min(1).max(256).optional().describe("Depth (default 16)"),
          tolerance: z.number().int().min(0).max(64).optional().describe("Max height range (default 2)"),
          maxWater: z.number().min(0).max(1).optional().describe("Max water fraction (default 0)"),
          maxWaterDepth: z.number().min(0).max(256).optional().describe("Max water depth (default 0)"),
          maxVegetation: z.number().min(0).max(1).optional().describe("Max tall-vegetation fraction (default 0.25)"),
          vegetationThreshold: z.number().int().min(0).max(64).optional().describe("Tall-vegetation height (default 2)"),
          near: z.tuple([z.number().int(), z.number().int()]).optional().describe("Rank by distance to [x,z] (default: player)"),
          limit: z.number().int().min(1).max(16).optional().describe("Max sites (default 4)"),
          target: z.enum(["mean", "median", "min", "max"]).optional().describe("Suggested ground Y mode (default median)"),
        })
        .optional()
        .describe("Find flat build sites in the region"),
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

        const mapSize = args.mapSize ?? 16;
        const playerPos: [number, number, number] | undefined =
          typeof player.x === "number" && typeof player.y === "number" && typeof player.z === "number"
            ? [player.x, player.y, player.z]
            : undefined;
        const asciiMap = mapSize > 0 ? renderTerrainAsciiMap(sample, { mapSize, playerPos }) : null;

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
          ...(asciiMap ? { map: asciiMap.text } : {}),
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

  defineTool({
    name: "inspect_space",
    title: "Inspect 3D space",
    summary: "Egocentric 8-direction obstacle/POI radar or 3D walkable cavity/room topology graph.",
    description:
      'Analyze true 3D navigable space around the player or a region. Modes: "radar" (default, 8-direction wall/drop/hazard rays + nearby POIs) ' +
      'or "cavities" (connected walkable rooms/caves and door/stair/ladder links).',
    inputSchema: {
      mode: z
        .enum(["radar", "cavities"])
        .optional()
        .describe('Analysis mode (default "radar")'),
      center: z
        .tuple([z.number().int(), z.number().int(), z.number().int()])
        .optional()
        .describe('Center [x,y,z] for mode:"radar" (default: player)'),
      from: z
        .tuple([z.number().int(), z.number().int(), z.number().int()])
        .optional()
        .describe('Start [x,y,z] for mode:"cavities" (default: around player)'),
      to: z
        .tuple([z.number().int(), z.number().int(), z.number().int()])
        .optional()
        .describe('End [x,y,z] for mode:"cavities" (default: around player)'),
      radius: z
        .number()
        .int()
        .min(4)
        .max(24)
        .optional()
        .describe("Scan radius in blocks (default 12 for radar, 16 for cavities)"),
      maxSpaces: z
        .number()
        .int()
        .min(1)
        .max(32)
        .optional()
        .describe('Max spaces returned for mode:"cavities" (default 12)'),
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
        const mode = args.mode ?? "radar";
        const query = await mod.worldQuery({
          kind: "space",
          mode,
          ...(args.center ? { center: args.center } : {}),
          ...(args.from ? { from: args.from } : {}),
          ...(args.to ? { to: args.to } : {}),
          ...(args.radius !== undefined ? { radius: args.radius } : {}),
          ...(args.maxSpaces !== undefined ? { maxSpaces: args.maxSpaces } : {}),
        });
        if (query.kind !== "space") {
          return errorResult("The mod returned an unexpected query result.");
        }
        if (query.mode === "radar") {
          return textResult(formatSpaceRadar(query as SpaceRadarQueryResult));
        }
        return textResult(formatSpaceCavities(query as SpaceCavitiesQueryResult));
      } catch (error) {
        return errorResult(`inspect_space failed: ${(error as Error).message}`);
      }
    },
  }),
  ];
}
