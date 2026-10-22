import { McpServer, type RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { labDistance, parseHex } from "./color.js";
import { dryRunWarnings, playerOverlap, reachEstimate, summarizeOps } from "./diagnostics.js";
import { computeFraming, type FramingResult, type ViewDirection } from "./framing.js";
import { writeHtmlPreview } from "./htmlPreview.js";
import type { ModClient } from "./modClient.js";
import { renderIsometric } from "./preview.js";
import { runBuildScript } from "./sandbox.js";
import type {
  BlockQueryResult,
  Bounds,
  HeightmapQueryResult,
  Palette,
  PaletteEntry,
  PlayerState,
} from "./types.js";

const SCRIPTING_GUIDE = `Write JavaScript. Globals: b (builder), mat (materials), palette, player, console, world, rng/noise2/noise3/fbm2, THREE (three.js core).

Coordinates are absolute block integers. b.origin() is the anchor passed to run_build_script, or the
player's block position at script start when no anchor is given. player.block is always the player's
real block position. The sandbox is synchronous. For terrain-adaptive builds pass worldSample
(a heightmap rectangle) to run_build_script; it is exposed as world.height(x,z), world.topBlock(x,z)
and world.loaded(x,z), returning null outside the sample or for unloaded columns. Query first, then
pass an explicit anchor for reproducible, ground-aligned builds.

Vectors: b.at(x,y,z), .add(dx,dy,dz), .above(n), .below(n), .north/.south/.east/.west(n).

Builder:
  b.set(pos, block)
  b.box(from, to, block) / b.fill(from, to, block)   solid cuboid
  b.hollow(from, to, block)                          hollow shell
  b.walls(from, to, block)                           4 vertical walls
  b.line(from, to, block)                            3D line
  b.sphere(center, radius, block) or b.sphere({center, radius, block, hollow:true})
  b.cylinder({base, radius, height, block, axis:"y", hollow:false})
  b.cone({base, height, radius, topRadius?, block, hollow?})  vertical cone/frustum
  b.replaceRecorded(from, to, match, block)          recolour already-recorded blocks only; match = block id, "prefix:*", array, or true
  b.copyRegion(from, to, {offset, rotate?, mirror?, match?, includeAir?})  copy recorded blocks; returns the copied count
  b.moveRegion(from, to, {offset, rotate?, mirror?, match?, includeAir?})  same, but removes the source
  b.clear(from, to)                                  fill with air
  b.each(from, to, (pos, ix, iy, iz) => blockSpec)   pattern callback; return null to skip
  b.group({at, rotate, mirror, variantSpace?, repeat:{count, step}}, fn)  transform + repeat; b.array is an alias
  b.count(); b.log("...")

Building components (use material forms automatically):
  b.roof({base, size:[w,d], height, type:"gable"|"hip"|"shed"|"pyramid"|"flat", axis:"x"|"z", overhang, material,
          gableEnds?: block, shell?: boolean})
  b.window({at, facing, width, height, glass, frame})   carves a 1-block-thick opening and adds glass/frame
  b.door({at, facing, hinge:"left"|"right", block?, open?})  places both door halves
  b.stairsRun({from, to, width, material})              vertical delta must be <= horizontal steps
  b.railing({from, to, material})                       level runs only; let the builder fill connections
  b.column({base, height, shape:"square"|"round", radius|size, material})
  Wall/fence/pane/bar connection states (north/east/south/west/up) are filled in automatically at the end.

Materials:
  const stone = mat.family("stone_bricks");   // {block, stairs, slab, wall, fence, pane}
  const m = mat({block:"stone_bricks", variants:[["mossy_stone_bricks",0.08]], stairs:"stone_brick_stairs", seed:7});
  mat.family finds matching stairs/slab/wall/fence/pane ids by name where they exist.
  Variants are deterministic; by default a group picks variants in local space, so repeated copies match.
  Use variantSpace:"world" for per-copy variation, and a fixed seed for reproducible builds.

Transforms:
  b.group({at:o, rotate:90, mirror:"x", repeat:{count:3, step:[10,0,0]}}, () => { ... })
  rotate must be a multiple of 90. Coordinates are local to the group origin, and block states
  (facing/axis/shape/hinge/connections) are remapped automatically. Mirror is around the group origin.
  repeat.step is in world axes (it is added after rotate/mirror).
  copyRegion/moveRegion operate on already committed blocks; they do not see writes captured inside a b.group callback.

Noise:
  noise2(x,z,{scale,seed}), noise3(x,y,z,{scale,seed}), fbm2(x,z,{octaves,scale,seed}), rng(seed)

three.js meshes (optional, real THREE core is loaded in the sandbox):
  const mesh = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, {depth:12}), new THREE.MeshStandardMaterial({color:0x8b5a2b}));
  mesh.position.set(x, y, z);
  b.mesh(root, {mode:"shell"|"solid", thickness:0.75, material?, interiorMaterial?, maxCells?, maxGridCells?, local?})
  THREE.Group transforms are honored. InstancedMesh is supported; visible:false nodes are skipped.
  1 unit = 1 block. Arbitrary rotations are voxelized.
  THREE material colors map to the nearest palette block; material arrays + geometry groups use per-group materials.
  mode "shell" (default) produces a hollow surface; "solid" flood-fills closed meshes and logs a warning if the mesh is open.
  interiorMaterial defaults to the first material. b.mesh returns the number of voxel cells.
  b.mesh uses the mesh's own world transform. Pass local:true inside b.group to ignore the root transform.

Blocks: "oak_planks" or "minecraft:oak_planks"; properties allowed: "oak_stairs[facing=north,half=bottom]".
Unknown block ids, unknown properties, invalid values and duplicate properties throw immediately with coordinates.
The palette carries the registry's property schema; generated states (stairs/connections) are validated by the game
on submission and any remaining invalid entries appear in invalidSamples.

Palette (nearest colour uses CIELAB):
  palette.nearest("#c8b28a", {category:"planks"}) -> block id
  palette.find(hex, {k:8, category?, tag?}) -> [{id, hex, category, tags, distance}]
  palette.byTag("minecraft:wool"); palette.byCategory("concrete"); palette.categories();
  palette.random({category:"wool", seed?:7})   // seed makes the sequence deterministic

player: {x,y,z,eyeY,yaw,pitch,dimension,creative,opLevel,strategy,reach,block:{x,y,z}}
strategy: "direct" (singleplayer), "command" (op /fill), "emulated" (creative placement, only within reach).

Example (anchor [x, groundY, z] is passed to run_build_script):
  const o = b.origin();
  const stone = mat.family("stone_bricks");
  const roofMat = mat.family("dark_oak_planks");
  b.box(o, o.add(11, 4, 9), stone);
  b.clear(o.add(2, 1, 2), o.add(9, 3, 8));
  b.window({at:o.add(3, 1, 0), facing:"south", width:2, height:2, glass:"glass_pane", frame:"dark_oak_planks"});
  b.roof({base:o.add(-1, 5, -1), size:[13, 11], height:4, type:"hip", material:roofMat});`;

const textResult = (value: unknown): CallToolResult => ({
  content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
});

const errorResult = (message: string): CallToolResult => ({
  isError: true,
  content: [{ type: "text", text: message }],
});

function requireWorld(player: PlayerState): string | null {
  if (!player.inWorld) {
    return "Not in a world. Join a singleplayer world or a server first.";
  }
  if (!player.creative && (player.opLevel ?? 0) < 2) {
    return "This mod needs creative mode (or op level 2 for command placement) to build.";
  }
  return null;
}

function requireInWorld(player: PlayerState): string | null {
  if (!player.inWorld) {
    return "Not in a world. Join a world first.";
  }
  return null;
}

async function ensureUsable(mod: ModClient): Promise<string | null> {
  await mod.ensureConnected();
  return mod.compatibilityError;
}

function filterPalette(palette: Palette, category?: string, tag?: string): PaletteEntry[] {
  const normalizedTag = tag && !tag.includes(":") ? `minecraft:${tag}` : tag;
  return palette.blocks.filter(
    (entry) => (!category || entry.category === category) && (!normalizedTag || entry.tags.includes(normalizedTag)),
  );
}

function categorySummary(palette: Palette): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>();
  for (const entry of palette.blocks) {
    counts.set(entry.category, (counts.get(entry.category) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);
}

function boundsFromCorners(a: [number, number, number], b: [number, number, number]): Bounds {
  return {
    minX: Math.min(a[0], b[0]),
    minY: Math.min(a[1], b[1]),
    minZ: Math.min(a[2], b[2]),
    maxX: Math.max(a[0], b[0]),
    maxY: Math.max(a[1], b[1]),
    maxZ: Math.max(a[2], b[2]),
  };
}

const SKIP_HINTS: Record<string, string> = {
  out_of_reach: "Blocks were out of emulated reach; move closer or split the build.",
  no_support: "Blocks had no supporting neighbour; build bottom-up or use direct placement.",
  no_item_form: "Some blocks have no item form and cannot be placed in emulated mode.",
  out_of_world: "Some blocks were outside the world height range.",
  noop: "Some blocks were already in the target state.",
  rejected: "Some placements were rejected by the game (collision, protection, or invalid state).",
  not_in_world: "Placement is not available in the current world/state.",
};

interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: z.ZodRawShape;
  handler: (args: any) => Promise<CallToolResult>;
}

interface ToolSummary {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

function defineTool<S extends z.ZodRawShape>(definition: {
  name: string;
  title: string;
  description: string;
  inputSchema: S;
  handler: (args: z.infer<z.ZodObject<S>>) => Promise<CallToolResult>;
}): ToolDefinition {
  return definition as ToolDefinition;
}

function worldToolDefinitions(mod: ModClient): ToolDefinition[] {
  return [
    defineTool({
      name: "run_build_script",
      title: "Run building script",
      description:
        "Build in Minecraft by writing JavaScript. The script records blocks with the b builder and the game places them " +
        "(directly in singleplayer, /fill when opped, emulated creative placement otherwise). " +
        "Blocks outside the player's reach are skipped in emulated mode. Use query_blocks for authoritative verification " +
        "and capture_view for visuals. Set preview:true to compile and return an isometric PNG without placing blocks " +
        "(previewView: iso/back/top); set dryRun:true for statistics only.\n\n" +
        SCRIPTING_GUIDE,
      inputSchema: {
        script: z.string().describe("JavaScript source using b, palette and player"),
        anchor: z
          .tuple([z.number().int(), z.number().int(), z.number().int()])
          .optional()
          .describe(
            "Deterministic origin for b.origin() and b.at() with no arguments. Defaults to the player's block position at script start.",
          ),
        dryRun: z
          .boolean()
          .optional()
          .describe("Only execute the script and return statistics, do not place blocks (works without creative/op)"),
        preview: z
          .boolean()
          .optional()
          .describe(
            "Render an isometric PNG preview of the compiled blocks instead of placing them (works without creative/op)",
          ),
        previewSize: z
          .number()
          .int()
          .min(128)
          .max(2048)
          .optional()
          .describe("Preview image size in pixels (default 768)"),
        previewView: z
          .enum(["iso", "back", "top"])
          .optional()
          .describe("Preview camera: iso (default), back (opposite side) or top (floor plan)"),
        previewHtml: z
          .boolean()
          .optional()
          .describe(
            "With preview:true, also write a self-contained three.js HTML viewer to a temp file and return its path (for humans; the AI should use the PNG)",
          ),
        scriptTimeoutSeconds: z.number().int().min(1).max(60).optional().describe("Sandbox execution limit (default 5)"),
        jobTimeoutSeconds: z.number().int().min(1).max(1800).optional().describe("How long to wait for placement (default 120)"),
        maxOps: z.number().int().min(1).max(2_000_000).optional().describe("Block operation cap (default 500000)"),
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
              .describe("Prefetch a heightmap and expose it to the script as world.height(x,z), world.topBlock(x,z), world.loaded(x,z)"),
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
          if (args.previewHtml && !args.preview) {
            return errorResult("previewHtml requires preview:true.");
          }
          const player = await mod.getPlayerState();
          const worldError = args.dryRun || args.preview ? requireInWorld(player) : requireWorld(player);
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
          let worldSample: {
            heightmap: {
              from: [number, number];
              to: [number, number];
              width: number;
              depth: number;
              ys: Array<number | null>;
              blocks?: Array<string | null>;
            };
          } | undefined;
          if (args.worldSample?.heightmap) {
            try {
              const sampled = (await mod.worldQuery({
                kind: "heightmap",
                ...args.worldSample.heightmap,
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
              return errorResult(`World sample failed: ${(error as Error).message}`);
            }
          }
          let result;
          try {
            result = await runBuildScript(args.script, {
              player,
              palette,
              anchor: args.anchor,
              world: worldSample,
              timeoutMs: (args.scriptTimeoutSeconds ?? 5) * 1000,
              maxOps: args.maxOps ?? 500_000,
            });
          } catch (error) {
            return errorResult(`Script failed: ${(error as Error).message}`);
          }

          const summary = summarizeOps(
            result.ops,
            result.stats.duplicateWrites,
            result.stats.internalOverwrites,
          );
          const worldMeta = worldSample
            ? {
                from: worldSample.heightmap.from,
                to: worldSample.heightmap.to,
                width: worldSample.heightmap.width,
                depth: worldSample.heightmap.depth,
              }
            : undefined;
          const overlap = playerOverlap(result.bbox, player, result.ops);
          const reach = reachEstimate(result.ops, player);
          const warnings = dryRunWarnings(summary, overlap, reach, player.strategy);

          if (result.error) {
            return textResult({
              dryRun: Boolean(args.dryRun),
              error: result.error,
              errorLocation: result.errorLocation,
              errorStack: result.errorStack,
              blocks: summary.blocks,
              nonAir: summary.nonAir,
              air: summary.air,
              counts: summary.counts,
              distinct: summary.distinct,
              duplicateWrites: summary.duplicateWrites,
              internalOverwrites: summary.internalOverwrites,
              worldSample: worldMeta,
              origin: result.origin,
              anchorApplied: result.anchorApplied,
              bbox: result.bbox,
              playerBlock: result.playerBlock,
              playerOverlap: overlap,
              emulatedReach: reach,
              warnings: [...warnings, "The script threw; no blocks were placed."],
              logs: result.logs,
              hint: "Fix the script error and retry.",
            });
          }
          if (result.ops.length === 0) {
            return textResult({
              message: "The script produced no blocks.",
              origin: result.origin,
              anchorApplied: result.anchorApplied,
              bbox: result.bbox,
              playerBlock: result.playerBlock,
              worldSample: worldMeta,
              stats: result.stats,
              logs: result.logs,
            });
          }
          if (args.preview) {
            const previewView = args.previewView ?? "iso";
            const preview = renderIsometric(result.ops, palette, {
              size: args.previewSize ?? 768,
              view: previewView,
            });
            const htmlPreview = args.previewHtml ? writeHtmlPreview(result.ops, palette) : null;
            const response: Record<string, unknown> = {
              preview: true,
              blocks: summary.blocks,
              nonAir: summary.nonAir,
              air: summary.air,
              counts: summary.counts,
              distinct: summary.distinct,
              duplicateWrites: summary.duplicateWrites,
              internalOverwrites: summary.internalOverwrites,
              worldSample: worldMeta,
              strategy: player.strategy,
              origin: result.origin,
              anchorApplied: result.anchorApplied,
              bbox: result.bbox,
              playerBlock: result.playerBlock,
              playerOverlap: overlap,
              emulatedReach: reach,
              warnings,
              image: {
                view: previewView,
                width: preview.width,
                height: preview.height,
                scale: preview.scale,
                visibleBlocks: preview.visibleBlocks,
                totalBlocks: preview.totalBlocks,
              },
              htmlPreview,
              logs: result.logs,
            };
            const hints: string[] = [
              "This is a preview; no blocks were placed. Remove preview:true to build.",
            ];
            if (args.previewHtml) {
              hints.push(
                htmlPreview
                  ? `Open ${htmlPreview.path} in a browser for an interactive three.js view.`
                  : "HTML preview requested but vendor/three.iife.js is unavailable; run npm run build:vendor.",
              );
            }
            if (!result.anchorApplied) {
              hints.push(
                "No anchor was provided; b.origin() is a snapshot of the player position at script start. " +
                  "Pass anchor for reproducible builds.",
              );
            }
            if (hints.length > 0) {
              response.hint = hints.join(" ");
            }
            return {
              content: [
                { type: "image" as const, data: preview.png.toString("base64"), mimeType: "image/png" },
                { type: "text" as const, text: JSON.stringify(response, null, 2) },
              ],
            };
          }
          if (args.dryRun) {
            const response: Record<string, unknown> = {
              dryRun: true,
              blocks: summary.blocks,
              nonAir: summary.nonAir,
              air: summary.air,
              counts: summary.counts,
              distinct: summary.distinct,
              duplicateWrites: summary.duplicateWrites,
              internalOverwrites: summary.internalOverwrites,
              worldSample: worldMeta,
              maxOps: result.stats.maxOps,
              opsUsed: result.stats.ops,
              opsHeadroom: result.stats.maxOps - result.stats.ops,
              strategy: player.strategy,
              origin: result.origin,
              anchorApplied: result.anchorApplied,
              bbox: result.bbox,
              playerBlock: result.playerBlock,
              playerOverlap: overlap,
              emulatedReach: reach,
              warnings,
              sample: result.ops.slice(0, 10),
              logs: result.logs,
            };
            const hints: string[] = [];
            if (!result.anchorApplied) {
              hints.push(
                "No anchor was provided; b.origin() is a snapshot of the player position at script start. " +
                  "Pass anchor for reproducible builds.",
              );
            }
            hints.push(
              "Dry-run checks block ids only. Property validity is confirmed by the game on submission; " +
                "use query_blocks first to inspect existing blocks.",
            );
            if (hints.length > 0) {
              response.hint = hints.join(" ");
            }
            return textResult(response);
          }

          const job = await mod.runJob(result.ops, (args.jobTimeoutSeconds ?? 120) * 1000, {
            origin: result.origin,
            bbox: result.bbox,
          });
          const mergedWarnings = [...new Set([...warnings, ...(job.warnings ?? [])])];
          const response: Record<string, unknown> = {
            ...job,
            requestedBlocks: result.ops.length,
            origin: job.origin ?? result.origin,
            anchorApplied: result.anchorApplied,
            bbox: job.bbox ?? result.bbox,
            playerBlock: result.playerBlock,
            worldSample: worldMeta,
            warnings: mergedWarnings,
            logs: result.logs,
          };
          const hints: string[] = [];
          if (job.status === "running") {
            hints.push("Placement continues in-game. Call get_status to follow progress; call cancel_job to stop.");
          }
          for (const [reason, count] of Object.entries(job.skipReasons ?? {})) {
            const explanation = SKIP_HINTS[reason];
            if (explanation && count > 0) {
              hints.push(`${count} × ${reason}: ${explanation}`);
            }
          }
          if ((job.unverified ?? 0) > 0) {
            hints.push(
              `${job.unverified} blocks were sent via commands and cannot be verified per-block; use query_blocks to confirm.`,
            );
          }
          if ((job.invalid ?? 0) > 0) {
            const samples = job.invalidSamples?.length ? ` (e.g. ${job.invalidSamples.join(", ")})` : "";
            hints.push(`${job.invalid} invalid block entries were dropped${samples}.`);
          }
          if (job.strategy === "emulated" && args.anchor) {
            const distance = Math.hypot(
              args.anchor[0] - (player.x ?? 0),
              args.anchor[1] - (player.y ?? 0),
              args.anchor[2] - (player.z ?? 0),
            );
            if (distance > (player.reach ?? 4.5) + 1) {
              hints.push(
                `The anchor is ${distance.toFixed(1)} blocks from the player, beyond the emulated reach of ${player.reach ?? 4.5}. ` +
                  "Move closer or use direct/command placement.",
              );
            }
          }
          if (job.viewMayBeStale) {
            hints.push(
              "Placement finished while the game was paused or unfocused and focus-loss pause suppression did not apply. " +
                "Verify with query_blocks or focus the game window before capture_view.",
            );
          }
          if (!result.anchorApplied) {
            hints.push(
              "No anchor was provided; b.origin() was the player position snapshot at script start. " +
                "Pass anchor for reproducible builds.",
            );
          }
          if (mergedWarnings.length > 0) {
            hints.push(...mergedWarnings);
          }
          if (hints.length > 0) {
            response.hint = hints.join(" ");
          }
          return textResult(response);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "get_job_history",
      title: "Get job history",
      description:
        "Returns recent build and undo jobs (newest first) with status, origin, bbox, placed/skipped counts, " +
        "skip-reason breakdown, warnings and undo depth. Kept in memory (up to 50 entries), cleared when leaving the world.",
      inputSchema: {
        limit: z.number().int().min(1).max(100).optional().describe("Maximum entries (default 20)"),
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
          return textResult(await mod.getJobHistory(args.limit ?? 20));
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "query_blocks",
      title: "Query blocks",
      description:
        "Read block states from an inclusive cuboid region. In singleplayer the integrated server is read (authoritative), " +
        "so results stay correct even when the client view is paused or stale. Air is skipped by default. " +
        "Returns matched/returned/truncated counts, per-block-id counts, and a list of hits capped by limit. " +
        "Volumes above 1,000,000 blocks are rejected; unloaded chunks are reported and skipped.",
      inputSchema: {
        from: z.tuple([z.number().int(), z.number().int(), z.number().int()]).describe("First corner [x,y,z]"),
        to: z.tuple([z.number().int(), z.number().int(), z.number().int()]).describe("Opposite corner [x,y,z]"),
        filter: z
          .union([z.string(), z.array(z.string())])
          .optional()
          .describe('Block id or prefix pattern ending in "*", e.g. "minecraft:oak_*"'),
        skipAir: z.boolean().optional().describe("Skip air blocks (default true)"),
        limit: z.number().int().min(1).max(10000).optional().describe("Maximum hits to return (default 1000)"),
        summary: z.boolean().optional().describe("Include per-block-id counts (top 100)"),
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
      description:
        "Read the topmost solid block Y for every column in an inclusive X/Z rectangle. " +
        "In singleplayer the integrated server is read (authoritative). ys is the top block Y " +
        "(place ground-level structures at ys + 1); unloaded columns are null. Areas above 16,384 columns are rejected.",
      inputSchema: {
        from: z.tuple([z.number().int(), z.number().int()]).describe("First corner [x,z]"),
        to: z.tuple([z.number().int(), z.number().int()]).describe("Opposite corner [x,z]"),
        heightmap: z
          .enum(["WORLD_SURFACE", "OCEAN_FLOOR", "MOTION_BLOCKING", "MOTION_BLOCKING_NO_LEAVES"])
          .optional()
          .describe("Heightmap type (default WORLD_SURFACE)"),
        includeTopBlock: z.boolean().optional().describe("Include the top block id per column (default true)"),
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
          const result = (await mod.worldQuery({ kind: "heightmap", ...args })) as HeightmapQueryResult;
          const hints: string[] = [];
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
      name: "get_palette",
      title: "Get block palette",
      description:
        "Returns blocks with their average texture colour, category and tags, extracted at runtime from vanilla + installed mods + resource packs. " +
        "Use category/tag filters to keep the list small; use find_blocks_by_color for colour search.",
      inputSchema: {
        category: z.string().optional().describe("e.g. wool, concrete, planks, terracotta, stone, other"),
        tag: z.string().optional().describe("Block tag, e.g. minecraft:wool"),
        limit: z.number().int().min(1).max(1000).optional().describe("Max entries (default 100)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const palette = await mod.getPalette();
          const filtered = filterPalette(palette, args.category, args.tag).sort((a, b) => a.id.localeCompare(b.id));
          return textResult({
            totalBlocks: palette.blocks.length,
            totalRegistryBlocks: palette.allBlocks.length,
            matched: filtered.length,
            categories: categorySummary(palette),
            blocks: filtered.slice(0, args.limit ?? 100),
          });
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "find_blocks_by_color",
      title: "Find blocks by color",
      description: "Finds the blocks whose average texture colour is closest to a hex colour (CIELAB distance).",
      inputSchema: {
        hex: z.string().describe("Target colour, e.g. #ff8800"),
        k: z.number().int().min(1).max(50).optional().describe("Number of results (default 8)"),
        category: z.string().optional(),
        tag: z.string().optional(),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const target = parseHex(args.hex);
          const palette = await mod.getPalette();
          const scored = filterPalette(palette, args.category, args.tag)
            .map((entry) => ({ ...entry, distance: labDistance(target, parseHex(entry.hex)) }))
            .sort((a, b) => a.distance - b.distance)
            .slice(0, args.k ?? 8)
            .map((entry) => ({
              id: entry.id,
              hex: entry.hex,
              category: entry.category,
              distance: Number(entry.distance.toFixed(2)),
            }));
          return textResult({ target: args.hex, results: scored });
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "get_player_state",
      title: "Get player state",
      description:
        "Position, dimension, view angles, game mode, permission level, pause/focus state, FOV/aspect, " +
        "active placement strategy, job progress and undo depth.",
      inputSchema: {},
      async handler() {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          return textResult(await mod.getPlayerState());
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "run_command",
      title: "Run command in game",
      description:
        "Execute a Minecraft command as the player and return its feedback without showing it in the player's chat. " +
        "A leading slash is optional. In singleplayer the command runs on the integrated server and returns success, " +
        "the command result code, and captured feedback. On a multiplayer server the command is sent to the server " +
        "and system-chat feedback is hidden and collected for a short window (waitTicks); result codes are unavailable " +
        "there and unrelated system messages in that window are hidden too. Commands that send player chat themselves " +
        "may still be visible. Normal permission checks apply. Examples: \"time set day\", " +
        "\"give @s minecraft:stone 64\", \"execute at @s run setblock ~ ~-1 ~ minecraft:gold_block\".",
      inputSchema: {
        command: z.string().describe("Command without the leading slash, e.g. \"time set day\""),
        waitTicks: z
          .number()
          .int()
          .min(1)
          .max(200)
          .optional()
          .describe("Multiplayer only: how many ticks to hide and collect system-chat feedback (default 10)"),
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
          const result = await mod.runCommand(args.command, args.waitTicks);
          const hints: string[] = [];
          if (player.jobActive) {
            hints.push("A build job is running; commands that change blocks may conflict with it.");
          }
          if (result.source === "client" && result.messages.length === 0) {
            hints.push(
              "No chat feedback arrived within the capture window. The server may not reply to this command, " +
                "or it replied later; retry with a larger waitTicks.",
            );
          }
          const response = hints.length > 0 ? { ...result, hint: hints.join(" ") } : result;
          return textResult(response);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "capture_view",
      title: "Capture a view",
      description:
        "Takes a screenshot through a detached freecam (the player's position and view are NOT changed, " +
        "and the free camera view is not shown on screen). Defaults to the player's eye position and view. " +
        "Provide lookAt to aim at a point, or pos+yaw/pitch explicitly. " +
        "Provide bbox plus view to auto-frame a build (view: south/north/east/west/top/iso, padding). " +
        "The frame is rendered offscreen at width x height (default 1280x720), independent of the window size; " +
        "maxWidth can optionally downscale the final image. The result reports FOV, camera safety and whether " +
        "all chunk sections finished compiling. Use query_blocks for authoritative verification.",
      inputSchema: {
        pos: z.tuple([z.number(), z.number(), z.number()]).optional().describe("Camera position [x,y,z]"),
        lookAt: z.tuple([z.number(), z.number(), z.number()]).optional().describe("Point to look at [x,y,z]"),
        bbox: z
          .tuple([
            z.tuple([z.number().int(), z.number().int(), z.number().int()]),
            z.tuple([z.number().int(), z.number().int(), z.number().int()]),
          ])
          .optional()
          .describe("Build bounds as two opposite corners [[x,y,z],[x,y,z]] for auto-framing"),
        view: z.enum(["south", "north", "east", "west", "top", "iso"]).optional().describe("View direction for bbox framing"),
        padding: z.number().min(1).max(3).optional().describe("Framing distance multiplier (default 1.15)"),
        fov: z.number().int().min(30).max(110).optional().describe("Temporary vertical FOV for the capture"),
        width: z.number().int().min(64).max(8192).optional().describe("Render width in pixels (default 1280)"),
        height: z.number().int().min(64).max(8192).optional().describe("Render height in pixels (default 720)"),
        maxWidth: z.number().int().min(0).max(8192).optional().describe("Optional final downscale cap (0 or omitted = no additional downscale)"),
        settleTicks: z.number().int().min(1).max(20).optional().describe("Minimum offscreen render passes before grabbing (default 4, or 8 when paused)"),
        yaw: z.number().optional().describe("Camera yaw in degrees (0 = +Z, 90 = -X)"),
        pitch: z.number().optional().describe("Camera pitch in degrees"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const player = await mod.getPlayerState();
          if (!player.inWorld) {
            return errorResult("Not in a world.");
          }
          const explicitCamera =
            args.pos !== undefined ||
            args.lookAt !== undefined ||
            args.yaw !== undefined ||
            args.pitch !== undefined;
          if (args.bbox && explicitCamera) {
            return errorResult("Use bbox alone, or pos/lookAt/yaw/pitch, not both.");
          }
          if (args.view && !args.bbox) {
            return errorResult("view requires bbox.");
          }

          const width = args.width ?? 1280;
          const height = args.height ?? 720;
          const fov = args.fov ?? player.fov ?? 70;
          const aspect = width / height;
          let framing: FramingResult | undefined;
          let eye: [number, number, number];
          let yaw: number;
          let pitch: number;

          if (args.bbox) {
            const bounds = boundsFromCorners(args.bbox[0], args.bbox[1]);
            framing = computeFraming(
              bounds,
              (args.view ?? "iso") as ViewDirection,
              args.padding ?? 1.15,
              fov,
              aspect,
            );
            eye = framing.pos;
            yaw = framing.yaw;
            pitch = framing.pitch;
          } else {
            eye = args.pos ?? [player.x ?? 0, player.eyeY ?? (player.y ?? 0) + 1.6, player.z ?? 0];
            yaw = args.yaw ?? player.yaw ?? 0;
            pitch = args.pitch ?? player.pitch ?? 0;
            if (args.lookAt) {
              const dx = args.lookAt[0] - eye[0];
              const dy = args.lookAt[1] - eye[1];
              const dz = args.lookAt[2] - eye[2];
              const horizontal = Math.sqrt(dx * dx + dz * dz);
              yaw = (Math.atan2(-dx, dz) * 180) / Math.PI;
              pitch = (-Math.atan2(dy, horizontal) * 180) / Math.PI;
            }
          }

          const shot = await mod.screenshot({
            pos: eye,
            yaw,
            pitch,
            fov: args.fov,
            width,
            height,
            maxWidth: args.maxWidth ?? 0,
            settleTicks: args.settleTicks,
          });
          const meta: Record<string, unknown> = {
            width: shot.width,
            height: shot.height,
            originalWidth: shot.originalWidth,
            originalHeight: shot.originalHeight,
            scale: shot.scale,
            position: eye.map((value) => Number(value.toFixed(2))),
            yaw: Number(yaw.toFixed(2)),
            pitch: Number(pitch.toFixed(2)),
            fov: shot.fov,
            renderWidth: shot.originalWidth,
            renderHeight: shot.originalHeight,
            maxWidth: shot.maxWidth,
            wasPaused: shot.wasPaused,
            windowActive: shot.windowActive,
            serverPaused: shot.serverPaused,
            pauseSuppressed: shot.pauseSuppressed,
            settleTicks: shot.settleTicks,
            framesRendered: shot.framesRendered,
            allSectionsRendered: shot.allSectionsRendered,
            repaused: shot.repaused,
            stalePossible: shot.stalePossible,
            camera: shot.camera,
            cameraWarnings: shot.cameraWarnings,
            warning: shot.warning ?? null,
          };
          if (framing) {
            meta.framing = framing;
          }
          const hints: string[] = [];
          if (shot.allSectionsRendered === false) {
            hints.push("Some chunk sections were still compiling; retry with a larger settleTicks if the image has gaps.");
          }
          if (shot.stalePossible) {
            hints.push(
              "The view may lag behind recent block changes. Verify with query_blocks or focus the game window and retry.",
            );
          }
          if (shot.cameraWarnings.length > 0) {
            hints.push(...shot.cameraWarnings);
          }
          if (framing && framing.distance > 256) {
            hints.push("The fitted camera is far from the build; chunks may not be loaded around it.");
          }
          if (hints.length > 0) {
            meta.hint = hints.join(" ");
          }
          return {
            content: [
              { type: "image" as const, data: shot.pngBase64, mimeType: "image/png" },
              { type: "text" as const, text: JSON.stringify(meta) },
            ],
          };
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "undo_last_job",
      title: "Undo last build",
      description:
        "Undo the most recent build. Each call pops one entry from the undo history (up to 10 jobs) and returns the " +
        "undone job id, its bounding box, skip reasons, and the remaining depth. Refused while a job is running, when " +
        "nothing is undoable, or when the recorded dimension differs from the current dimension. Best effort on servers " +
        "and reach-limited in emulated mode.",
      inputSchema: {},
      async handler() {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const result = await mod.undo(180000);
          const response: Record<string, unknown> = { ...result };
          if (result.partial) {
            response.hint =
              "Some restores were skipped or the undo was cancelled; the record is retained. Retry undo_last_job or inspect get_job_history.";
          } else if (Object.keys(result.skipReasons ?? {}).length > 0) {
            response.hint = "No-op restores are counted as skipped and do not indicate a failure.";
          }
          return textResult(response);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "cancel_job",
      title: "Cancel build job",
      description: "Stops the active build job (and clears queued jobs). Omit jobId to cancel whatever is running.",
      inputSchema: {
        jobId: z.string().optional(),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const ok = await mod.cancel(args.jobId);
          return textResult({ cancelled: ok });
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),
  ];
}

export function registerWorldTools(server: McpServer, mod: ModClient): RegisteredTool[] {
  return worldToolDefinitions(mod).map((tool) =>
    server.registerTool(
      tool.name,
      { title: tool.title, description: tool.description, inputSchema: tool.inputSchema },
      (args) => tool.handler(args),
    ),
  );
}

function describeWorldTools(mod: ModClient): ToolSummary[] {
  return worldToolDefinitions(mod).map((tool) => {
    const { $schema, ...inputSchema } = z.toJSONSchema(z.object(tool.inputSchema));
    return {
      name: tool.name,
      title: tool.title,
      description: tool.description,
      inputSchema: inputSchema as Record<string, unknown>,
    };
  });
}

const OFFLINE_HINT =
  "Minecraft is not reachable. Start the game with the mcp-for-minecraft mod, enter a world, " +
  "then call get_status again.";

export function registerStatusTool(
  server: McpServer,
  mod: ModClient,
  enableWorldTools: () => void,
  eagerTools = false,
): void {
  server.registerTool(
    "get_status",
    {
      title: "Get bridge status",
      description: eagerTools
        ? "Checks whether Minecraft is running and whether a world is loaded. " +
          "All tools are registered at startup, so no unlocking step is needed; this only reports readiness."
        : "Call this first. Checks whether Minecraft is running and whether a world is loaded. " +
          "Once both are true it enables the remaining tools and returns their full definitions. " +
          "Otherwise it says what the user needs to do; the other tools stay hidden until then.",
      inputSchema: {},
    },
    async () => {
      const status: Record<string, unknown> = {
        connected: false,
        inWorld: false,
        toolsEnabled: eagerTools,
        toolMode: eagerTools ? "eager" : "progressive",
      };
      try {
        await mod.ensureConnected();
        status.connected = true;
        status.protocol = mod.protocol;
        status.bridge = mod.info;
        status.lastError = mod.error;
        status.reconnect = mod.reconnectInfo;
        if (mod.compatibilityError) {
          status.protocolError = mod.compatibilityError;
        }
        const player = await mod.getPlayerState();
        status.player = player;
        status.inWorld = player.inWorld;
        if (!player.inWorld) {
          status.hint =
            "Minecraft is running, but no world is loaded. Join a singleplayer world or a server, " +
            "then call get_status again.";
          return textResult(status);
        }
        enableWorldTools();
        status.toolsEnabled = true;
        const warnings: string[] = [];
        if (!player.creative && (player.opLevel ?? 0) < 2) {
          warnings.push("Building requires creative mode or op level 2.");
        }
        if (player.paused || player.serverPaused) {
          warnings.push(
            "Singleplayer is paused. Build jobs and screenshots temporarily resume the integrated server; " +
              "world reads are server-authoritative.",
          );
        } else if (player.windowActive === false) {
          warnings.push(
            "The game window is not focused. MCP work keeps the server running, but rendering may be throttled.",
          );
        }
        if (player.pauseSuppressed) {
          warnings.push(
            "Focus-loss pause is temporarily suppressed while MCP work is active; it will be restored automatically.",
          );
        }
        if (mod.compatibilityError) {
          warnings.push(mod.compatibilityError);
        }
        if (mod.error) {
          warnings.push(`Last bridge error: ${mod.error}`);
        }
        if (warnings.length > 0) {
          status.warning = warnings.join(" ");
        }
        status.tools = describeWorldTools(mod);
        status.hint = "The tools listed above are now enabled.";
        return textResult(status);
      } catch (error) {
        status.error = (error as Error).message;
        status.lastError = mod.error;
        status.reconnect = mod.reconnectInfo;
        status.hint = OFFLINE_HINT;
        return textResult(status);
      }
    },
  );
}
