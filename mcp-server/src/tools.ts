import { McpServer, type RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { labDistance, parseHex } from "./color.js";
import { dryRunWarnings, playerOverlap, summarizeOps } from "./diagnostics.js";
import {
  computeFraming,
  computeInsideFraming,
  nextInsideCorner,
  type ExteriorViewDirection,
  type FramingResult,
  type InsideCorner,
} from "./framing.js";
import { writeHtmlPreview } from "./htmlPreview.js";
import type { ModClient } from "./modClient.js";
import { renderIsometric } from "./preview.js";
import { runBuildScript } from "./sandbox.js";
import type {
  BlockQueryResult,
  Bounds,
  CompactBlockSample,
  DataOp,
  EntityOp,
  EntityQueryResult,
  HeightmapQueryResult,
  Op,
  Palette,
  PaletteEntry,
  PlayerState,
  ScreenshotResult,
  WorldSample,
} from "./types.js";

const SCRIPTING_GUIDE = `Write JavaScript. Globals: b (builder), mat (materials), palette, player, console, world, rng/noise2/noise3/fbm2, THREE (three.js core).

Coordinates are absolute block integers. b.origin() is the anchor passed to run_build_script, or the
player's block position at script start when no anchor is given. player.block is always the player's
real block position. The sandbox is synchronous. For terrain-adaptive builds pass worldSample
(heightmap and/or blocks) to run_build_script; heightmaps are exposed as world.height(x,z),
world.topBlock(x,z) and world.loaded(x,z); block samples add world.getBlock(x,y,z),
world.blocks(from,to) and world.eachBlock(from,to,fn). Query first, then pass an explicit anchor for
reproducible, ground-aligned builds.

Orientation: stair facing is the high/ascend direction (the full side of the step); half=bottom|top selects the slab half.
Slab type=bottom|top|double. b.trapdoor({on}) takes the supporting face (north/east/south/west/up/
down). b.mount local axes are x=right, y=up, z=outward when viewed from outside the wall.
Layout-dependent states (stair shape, fence/wall/pane connections, gate in_wall) are filled
automatically after the script unless autoState:false is passed; explicit properties always win.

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
  b.snapshotRegion(from, to, {offset, rotate?, mirror?, match?, includeAir?, deriveStates?, overwrite?})
                                                      import existing world blocks from worldSample.blocks;
                                                      deriveStates (default true) strips stair/connection
                                                      props so the solver recomputes them at the new location;
                                                      call at top level (it uses world coordinates)
  b.clear(from, to)                                  fill with air
  b.each(from, to, (pos, ix, iy, iz) => blockSpec)   pattern callback; return null to skip
  b.group({at, rotate, mirror, variantSpace?, repeat:{count, step}}, fn)  transform + repeat; b.array is an alias
  b.mount({at, face}, fn)                             face-local detail frame (x=right, y=up, z=outward)
  b.stamp(patternRows, {at, face, legend, mirror?})  character-matrix facade; space/. skip, _ air
  b.count(); b.log("...")

Fine-detail helpers:
  b.stair({at, facing?, half?, shape?, material})    omit shape (or shape:"auto") to let the solver decide
  b.slab({at, type?:"bottom"|"top"|"double", material})
  b.trapdoor({at, on?, facing?, half?, open?, material})  on = supporting face
  b.fenceGate({at, facing?, open?, material})
  b.slabRun({from, to, width, type, material})       level slab strip
  b.stairPath({from, points?, to?, width?, rise?, material})  L-shaped/curved stair runs
  b.sill({at, face, width, style:"slab"|"stairs", material})
  b.trim({at, face, length, style:"simple"|"base"|"cornice", material}) / b.cornice(...)
  b.shutter({at, face, width, height, material, open?})   vertical trapdoor slats
  b.hatch({at, face:"up"|"down", width?, depth?, material, open?})
  b.louver({at, face, width, height, material})      shutter with alternating halves
  b.balustrade({from, to, material, style:"fence"|"wall"|"pane", postEvery?, postHeight?, gateAt?})
  b.pergola({from, to, height, material, postEvery?, crossBeams?})
  b.trellis({at, face, width, height, material, spacing?})
  b.arch({at, face, width, height?, style:"round"|"flat"|"segmental", material, carve?})
                                                      blocky arch cutout/frame; widths >= 7 read better

Building components (use material forms automatically):
  b.roof({base, size:[w,d], height, type:"gable"|"hip"|"shed"|"pyramid"|"flat", axis:"x"|"z", overhang, material,
          gableEnds?: block, shell?: boolean})
  b.window({at, facing, width, height, glass, frame})   carves a 1-block-thick opening and adds glass/frame
  b.door({at, facing, hinge:"left"|"right", block?, open?})  places both door halves
  b.stairsRun({from, to, width, material})              vertical delta must be <= horizontal steps
  b.railing({from, to, material})                       level runs only; let the builder fill connections
  b.column({base, height, shape:"square"|"round", radius|size, material})
  Wall/fence/pane/bar connection states (north/east/south/west/up) are filled in automatically at the end.

Decorations (block entities + entities; applied after blocks):
  b.sign(pos, lines, {kind:"standing"|"wall"|"hanging"|"wall_hanging", wood?, facing?, color?, glowing?, waxed?, backLines?})
    // lines are plain-text components; helper handles the 26.2 sign NBT format
  b.banner(pos, {kind:"standing"|"wall", color?, facing?, rotation?, patterns?:[{pattern,color}]})
  b.itemFrame(pos, {facing, item?, count?, components?, rotation? 0-7, glow?, invisible?, fixed?})
  b.armorStand(pos, {facing?, yaw?, pose?:{head?,body?,leftArm?,rightArm?,leftLeg?,rightLeg?}, arms?, small?,
                     invisible?, marker?, noBasePlate?, name?, equipment?:{head,chest,legs,feet,mainhand,offhand}})
  b.container(pos, {block:"chest"|"barrel"|"shulker_box"|"chiseled_bookshelf", facing?,
                    items?:[{slot,item,count?,components?}], name?})
  b.flowerPot(pos, plant)                               e.g. "oak_sapling" -> potted_oak_sapling
  b.blockData(pos, snbt) / b.entity(type, pos, {facing?,yaw?,pitch?,nbt?})   raw escape hatch
  pos is a block anchor. facing is the visible direction (item frames/paintings need a supporting wall/ceiling).
  Sign/banner/container/flower-pot use block states + block entity NBT; item frames/armor stands are entities.
  Entities require the direct singleplayer strategy; command mode rejects them. NBT/entity ids are validated by the game.
  Decorations work inside b.group; positions/facing/yaw rotate and mirror. Raw NBT orientation fields are not rewritten.

Materials:
  const stone = mat.family("stone_bricks");   // {block, stairs, slab, wall, fence, fence_gate, pane, trapdoor, door}
  const m = mat({block:"stone_bricks", variants:[["mossy_stone_bricks",0.08]], stairs:"stone_brick_stairs", seed:7});
  mat.family finds matching stairs/slab/wall/fence/gate/pane/trapdoor/door ids by name where they exist.
  Variants are deterministic; by default a group picks variants in local space, so repeated copies match.
  Use variantSpace:"world" for per-copy variation, and a fixed seed for reproducible builds.

Transforms:
  b.group({at:o, rotate:90, mirror:"x", repeat:{count:3, step:[10,0,0]}}, () => { ... })
  rotate must be a multiple of 90. Coordinates are local to the group origin, and block states
  (facing/axis/shape/hinge/connections) are remapped automatically. Mirror is around the group origin.
  repeat.step is in world axes (it is added after rotate/mirror).
  copyRegion/moveRegion operate on already committed blocks; they do not see writes captured inside a b.group callback.
  snapshotRegion reads from worldSample.blocks and is the way to reuse or rotate an existing build.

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
Stair shapes and fence/wall/pane connections are derived after the script; explicit states are preserved.
Remaining invalid entries are reported in invalidSamples by the game on submission.

Palette (nearest colour uses CIELAB):
  palette.nearest("#c8b28a", {category:"planks"}) -> block id
  palette.find(hex, {k:8, category?, tag?}) -> [{id, hex, category, tags, distance}]
  palette.byTag("minecraft:wool"); palette.byCategory("concrete"); palette.categories();
  palette.random({category:"wool", seed?:7})   // seed makes the sequence deterministic

player: {x,y,z,eyeY,yaw,pitch,dimension,creative,opLevel,strategy,reach,block:{x,y,z}}
strategy: "direct" (singleplayer integrated server) or "command" (op level 2 /fill); "none" means building is not permitted.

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

function fitMultiViewSize(
  width: number,
  height: number,
  count: number,
  maxTotalPixels: number,
): { width: number; height: number; scale: number } {
  let w = width;
  let h = height;
  while (w * h * count > maxTotalPixels && (w > 160 || h > 90)) {
    w = Math.max(160, Math.floor(w * 0.95));
    h = Math.max(90, Math.floor(h * 0.95));
  }
  return { width: w, height: h, scale: Number((w / width).toFixed(3)) };
}

function autoStateHint(stats: { shapes: number; connections: number } | undefined): string | null {
  if (!stats || stats.shapes + stats.connections === 0) {
    return null;
  }
  const parts: string[] = [];
  if (stats.shapes > 0) {
    parts.push(`${stats.shapes} stair shape(s)`);
  }
  if (stats.connections > 0) {
    parts.push(`${stats.connections} connection state group(s)`);
  }
  return `autoState filled ${parts.join(" and ")} from the final layout.`;
}

function decorSummary(dataOps: DataOp[], entityOps: EntityOp[]) {  const typeCounts = new Map<string, number>();
  for (const entity of entityOps) {
    typeCounts.set(entity.type, (typeCounts.get(entity.type) ?? 0) + 1);
  }
  const preview = (nbt: string) => (nbt.length > 200 ? `${nbt.slice(0, 200)}…` : nbt);
  return {
    dataOps: dataOps.length,
    entityOps: entityOps.length,
    entityTypes: [...typeCounts.entries()].map(([type, count]) => ({ type, count })),
    dataSamples: dataOps.slice(0, 5).map((op) => ({ x: op.x, y: op.y, z: op.z, nbt: preview(op.nbt) })),
    entitySamples: entityOps.slice(0, 5).map((op) => ({
      type: op.type,
      x: op.x,
      y: op.y,
      z: op.z,
      facing: op.facing ?? null,
      nbt: preview(op.nbt),
    })),
  };
}

function requireWorld(player: PlayerState): string | null {
  if (!player.inWorld) {
    return "Not in a world. Join a singleplayer world or a server first.";
  }
  if (!player.singleplayer && (player.opLevel ?? 0) < 2) {
    return "This mod needs op level 2 on a server to build; on singleplayer the integrated server is used directly.";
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

function expandBounds(bounds: Bounds, radius: number): Bounds {
  return {
    minX: bounds.minX - radius,
    minY: bounds.minY - radius,
    minZ: bounds.minZ - radius,
    maxX: bounds.maxX + radius,
    maxY: bounds.maxY + radius,
    maxZ: bounds.maxZ + radius,
  };
}

function compactToSample(result: BlockQueryResult): CompactBlockSample | null {
  if (!result.blockTable || !result.cells) {
    return null;
  }
  return {
    from: result.from,
    to: result.to,
    blockTable: result.blockTable,
    cells: result.cells,
  };
}

function compactToOps(result: BlockQueryResult): Op[] {
  if (!result.blockTable || !result.cells) {
    return [];
  }
  const ops: Op[] = [];
  for (const cell of result.cells) {
    const block = result.blockTable[cell[3]];
    if (typeof block === "string") {
      ops.push({ x: cell[0], y: cell[1], z: cell[2], block });
    }
  }
  return ops;
}

const SKIP_HINTS: Record<string, string> = {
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
        "(directly in singleplayer, batched /setblock and /fill on servers with op level 2). Building is refused " +
        "without op level 2 outside singleplayer. Scripts can also place signs, banners, containers, item frames, " +
        "armor stands and other decorations. Use query_blocks (includeData for block entities) and query_entities for " +
        "authoritative verification, and capture_view for visuals. Set preview:true to compile and return an isometric PNG " +
        "without placing blocks (previewView: iso/back/top); set dryRun:true for statistics only. " +
        "Stair shapes and fence/wall/pane connections are derived automatically; previewFocus zooms into a detail region, " +
        "previewContext draws existing world blocks dimmed around it, and worldSample.blocks exposes existing states to " +
        "the script for edits and b.snapshotRegion.\n\n" +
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
          .describe("Only execute the script and return statistics, do not place blocks (does not require op)"),
        preview: z
          .boolean()
          .optional()
          .describe(
            "Render an isometric PNG preview of the compiled blocks instead of placing them (does not require op)",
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
          .describe("With preview:true, render and frame only this region (useful for inspecting fine details)"),
        previewContext: z
          .boolean()
          .optional()
          .describe(
            "With preview:true, fetch existing world blocks around the build and render them dimmed as context (does not require op)",
          ),
        previewContextRadius: z
          .number()
          .int()
          .min(0)
          .max(32)
          .optional()
          .describe("Padding around the preview focus/bbox when previewContext is true (default 4)"),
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
          let worldSample: WorldSample | undefined;
          const sampleWarnings: string[] = [];
          let blockSampleMeta: Record<string, unknown> | undefined;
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
          if (args.worldSample?.blocks) {
            const request = args.worldSample.blocks;
            try {
              const sampled = (await mod.worldQuery({
                kind: "blocks",
                from: request.from,
                to: request.to,
                skipAir: !request.includeAir,
                compact: true,
                limit: request.limit ?? 65_536,
                filter: request.filter,
              })) as BlockQueryResult;
              const compact = compactToSample(sampled);
              if (!compact) {
                throw new Error("the mod did not return a compact block sample");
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
              return errorResult(`World block sample failed: ${(error as Error).message}`);
            }
          }
          if (args.previewFocus && !args.preview) {
            return errorResult("previewFocus requires preview:true.");
          }
          if (args.previewContext && !args.preview) {
            return errorResult("previewContext requires preview:true.");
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
              autoState: args.autoState ?? true,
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
                ...(worldSample.heightmap
                  ? {
                      from: worldSample.heightmap.from,
                      to: worldSample.heightmap.to,
                      width: worldSample.heightmap.width,
                      depth: worldSample.heightmap.depth,
                    }
                  : {}),
                ...(blockSampleMeta ? { blocks: blockSampleMeta } : {}),
              }
            : undefined;
          const overlap = playerOverlap(result.bbox, player, result.ops);
          const warnings = [
            ...dryRunWarnings(summary, overlap),
            ...sampleWarnings,
            ...(result.autoState?.warnings ?? []),
          ];
          const decor = decorSummary(result.dataOps, result.entityOps);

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
              decor,
              autoState: result.autoState,
              warnings: [...warnings, "The script threw; no blocks or decorations were placed."],
              logs: result.logs,
              hint: "Fix the script error and retry.",
            });
          }
          if (result.ops.length === 0 && result.dataOps.length === 0 && result.entityOps.length === 0) {
            return textResult({
              message: "The script produced no blocks or decorations.",
              origin: result.origin,
              anchorApplied: result.anchorApplied,
              bbox: result.bbox,
              playerBlock: result.playerBlock,
              worldSample: worldMeta,
              stats: result.stats,
              autoState: result.autoState,
              logs: result.logs,
            });
          }
          if (args.preview) {
            const previewView = args.previewView ?? "iso";
            const previewFocus = args.previewFocus
              ? boundsFromCorners(args.previewFocus.from, args.previewFocus.to)
              : undefined;
            if (result.ops.length === 0) {
              return textResult({
                preview: true,
                blocks: 0,
                decor,
                autoState: result.autoState,
                origin: result.origin,
                anchorApplied: result.anchorApplied,
                bbox: result.bbox,
                playerBlock: result.playerBlock,
                worldSample: worldMeta,
                logs: result.logs,
                hint:
                  "This script only produced block-entity/entity decorations. The isometric preview renders blocks only; " +
                  "remove preview:true to place them, then verify with capture_view, query_blocks includeData or query_entities.",
              });
            }
            let contextOps: Op[] | undefined;
            let contextMeta: Record<string, unknown> | undefined;
            const previewHints: string[] = [];
            if (args.previewContext) {
              const contextBase = previewFocus ?? result.bbox;
              if (!contextBase) {
                previewHints.push("previewContext was requested but the build has no bounds to sample around.");
              } else {
                const region = expandBounds(contextBase, args.previewContextRadius ?? 4);
                try {
                  const sampled = (await mod.worldQuery({
                    kind: "blocks",
                    from: [region.minX, region.minY, region.minZ],
                    to: [region.maxX, region.maxY, region.maxZ],
                    skipAir: true,
                    compact: true,
                    limit: 100_000,
                  })) as BlockQueryResult;
                  contextOps = compactToOps(sampled);
                  contextMeta = {
                    from: [region.minX, region.minY, region.minZ],
                    to: [region.maxX, region.maxY, region.maxZ],
                    blocks: contextOps.length,
                    truncated: sampled.truncated,
                  };
                  if (sampled.truncated) {
                    previewHints.push(
                      "Preview context was truncated; narrow previewFocus or reduce previewContextRadius.",
                    );
                  }
                  if (sampled.unloadedChunks > 0) {
                    previewHints.push(
                      `${sampled.unloadedChunks} unloaded chunk(s) were skipped in the preview context.`,
                    );
                  }
                } catch (error) {
                  contextMeta = { error: (error as Error).message };
                  previewHints.push(`Preview context could not be read: ${(error as Error).message}`);
                }
              }
            }
            const preview = renderIsometric(result.ops, palette, {
              size: args.previewSize ?? 768,
              view: previewView,
              focus: previewFocus,
              contextOps,
            });
            const htmlPreview = args.previewHtml
              ? writeHtmlPreview(result.ops, palette, { focus: previewFocus, contextOps })
              : null;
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
              decor,
              autoState: result.autoState,
              previewFocus: previewFocus ?? null,
              previewContext: contextMeta ?? null,
              warnings,
              image: {
                view: previewView,
                width: preview.width,
                height: preview.height,
                scale: preview.scale,
                visibleBlocks: preview.visibleBlocks,
                totalBlocks: preview.totalBlocks,
                contextBlocks: preview.contextBlocks,
              },
              htmlPreview,
              logs: result.logs,
            };
            const hints: string[] = [
              "This is a preview; no blocks were placed. Remove preview:true to build.",
            ];
            if (previewHints.length > 0) {
              hints.push(...previewHints);
            }
            const autoHint = autoStateHint(result.autoState);
            if (autoHint) {
              hints.push(autoHint);
            }
            if (decor.dataOps > 0 || decor.entityOps > 0) {
              hints.push(
                `Preview renders blocks only; ${decor.dataOps} block-entity op(s) and ${decor.entityOps} entity op(s) ` +
                  "are not shown. Use capture_view after placing to inspect them.",
              );
            }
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
              decor,
              autoState: result.autoState,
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
              "Dry-run checks block ids only. Property validity and decoration NBT/entity ids are confirmed by the game " +
                "on submission; use query_blocks first to inspect existing blocks.",
            );
            const autoHint = autoStateHint(result.autoState);
            if (autoHint) {
              hints.push(autoHint);
            }
            if (hints.length > 0) {
              response.hint = hints.join(" ");
            }
            return textResult(response);
          }

          if (player.strategy === "command" && result.entityOps.length > 0) {
            return errorResult(
              "Decoration entities (item frames, armor stands, paintings, …) require the direct singleplayer strategy. " +
                "Run the script in a singleplayer world, or move the entity part to run_command /summon.",
            );
          }
          const job = await mod.runJob(
            { ops: result.ops, dataOps: result.dataOps, entityOps: result.entityOps },
            (args.jobTimeoutSeconds ?? 120) * 1000,
            { origin: result.origin, bbox: result.bbox },
          );
          const mergedWarnings = [...new Set([...warnings, ...(job.warnings ?? [])])];
          const response: Record<string, unknown> = {
            ...job,
            requestedBlocks: result.ops.length,
            decor,
            autoState: result.autoState,
            origin: job.origin ?? result.origin,
            anchorApplied: result.anchorApplied,
            bbox: job.bbox ?? result.bbox,
            playerBlock: result.playerBlock,
            worldSample: worldMeta,
            warnings: mergedWarnings,
            logs: result.logs,
          };
          const hints: string[] = [];
          const autoHint = autoStateHint(result.autoState);
          if (autoHint) {
            hints.push(autoHint);
          }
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
          if ((job.invalidData ?? 0) > 0) {
            const samples = job.invalidDataSamples?.length ? ` (e.g. ${job.invalidDataSamples.join(", ")})` : "";
            hints.push(`${job.invalidData} invalid block-entity entries were dropped${samples}.`);
          }
          if ((job.invalidEntities ?? 0) > 0) {
            const samples = job.invalidEntitySamples?.length
              ? ` (e.g. ${job.invalidEntitySamples.join(", ")})`
              : "";
            hints.push(`${job.invalidEntities} invalid entity entries were dropped${samples}.`);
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
        "Provide bbox plus view to auto-frame a build (view: south/north/east/west/top/iso/inside, padding). " +
        "view:'inside' places the camera at eye height just inside a bbox corner, looking across the room; use corner to pick a side. " +
        "Provide views:[{view,corner?,padding?,fov?}] to capture up to 6 angles in one call (requires bbox, rendered at 960x540 by default). " +
        "The frame is rendered offscreen at width x height, independent of the window size; maxWidth can optionally downscale " +
        "the final image. The result reports FOV, camera safety and whether all chunk sections finished compiling. " +
        "Use query_blocks includeData / query_entities for authoritative decoration verification.",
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
        view: z
          .enum(["south", "north", "east", "west", "top", "iso", "inside"])
          .optional()
          .describe("View direction for bbox framing; 'inside' is an interior eye-level view"),
        views: z
          .array(
            z.object({
              view: z.enum(["south", "north", "east", "west", "top", "iso", "inside"]),
              corner: z.enum(["auto", "nw", "ne", "sw", "se"]).optional(),
              padding: z.number().min(1).max(3).optional(),
              fov: z.number().int().min(30).max(110).optional(),
            }),
          )
          .min(1)
          .max(6)
          .optional()
          .describe("Capture multiple views in one call; requires bbox and excludes view/pos/lookAt/yaw/pitch"),
        corner: z
          .enum(["auto", "nw", "ne", "sw", "se"])
          .optional()
          .describe("Interior camera corner for view:'inside' (default auto = nearest to player)"),
        eyeHeight: z.number().min(0.1).max(8).optional().describe("Interior camera eye height above the floor (default 1.6)"),
        inset: z.number().min(0.25).max(8).optional().describe("Interior camera inset from the wall (default 1)"),
        padding: z.number().min(1).max(3).optional().describe("Framing distance multiplier (default 1.15)"),
        fov: z.number().int().min(30).max(110).optional().describe("Temporary vertical FOV for the capture"),
        width: z.number().int().min(64).max(8192).optional().describe("Render width in pixels (default 1280, or 960 for views)"),
        height: z.number().int().min(64).max(8192).optional().describe("Render height in pixels (default 720, or 540 for views)"),
        maxWidth: z.number().int().min(0).max(8192).optional().describe("Optional final downscale cap (0 or omitted = no additional downscale)"),
        maxTotalPixels: z
          .number()
          .int()
          .min(250_000)
          .max(5_000_000)
          .optional()
          .describe("Pixel budget for views (default 2,200,000); dimensions shrink to fit"),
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
          const playerPos: [number, number, number] = [player.x ?? 0, player.y ?? 0, player.z ?? 0];
          const explicitCamera =
            args.pos !== undefined ||
            args.lookAt !== undefined ||
            args.yaw !== undefined ||
            args.pitch !== undefined;
          if (args.views) {
            if (!args.bbox) {
              return errorResult("views requires bbox.");
            }
            if (args.view !== undefined || explicitCamera) {
              return errorResult("views is mutually exclusive with view/pos/lookAt/yaw/pitch.");
            }
          }
          if (args.bbox && explicitCamera) {
            return errorResult("Use bbox alone, or pos/lookAt/yaw/pitch, not both.");
          }
          if (args.view && !args.bbox) {
            return errorResult("view requires bbox.");
          }

          if (args.views) {
            const bounds = boundsFromCorners(args.bbox![0], args.bbox![1]);
            const requestedWidth = args.width ?? 960;
            const requestedHeight = args.height ?? 540;
            const maxTotalPixels = args.maxTotalPixels ?? 2_200_000;
            const size = fitMultiViewSize(requestedWidth, requestedHeight, args.views.length, maxTotalPixels);
            const content: CallToolResult["content"] = [];
            const viewMeta: Array<Record<string, unknown>> = [];
            const hints: string[] = [];
            let anySuccess = false;

            for (const spec of args.views) {
              const isInside = spec.view === "inside";
              const fov = spec.fov ?? args.fov ?? (isInside ? 75 : player.fov ?? 70);
              const aspect = size.width / size.height;
              let corner: InsideCorner = spec.corner ?? "auto";
              let inset = args.inset ?? 1;
              let framing: FramingResult = isInside
                ? computeInsideFraming(bounds, {
                    corner,
                    inset,
                    eyeHeight: args.eyeHeight,
                    player: playerPos,
                  })
                : computeFraming(
                    bounds,
                    spec.view as ExteriorViewDirection,
                    spec.padding ?? args.padding ?? 1.15,
                    fov,
                    aspect,
                  );
              let shot: ScreenshotResult | null = null;
              let attempts = 0;
              try {
                while (true) {
                  shot = await mod.screenshot({
                    pos: framing.pos,
                    yaw: framing.yaw,
                    pitch: framing.pitch,
                    fov,
                    width: size.width,
                    height: size.height,
                    maxWidth: args.maxWidth ?? 0,
                    settleTicks: args.settleTicks,
                  });
                  if (!isInside || !shot.camera.inSolid || attempts >= 2) {
                    break;
                  }
                  attempts++;
                  if (attempts === 2 && framing.corner) {
                    corner = nextInsideCorner(framing.corner);
                    inset = args.inset ?? 1;
                  } else {
                    inset += 0.75;
                  }
                  framing = computeInsideFraming(bounds, {
                    corner,
                    inset,
                    eyeHeight: args.eyeHeight,
                    player: playerPos,
                  });
                }
              } catch (error) {
                viewMeta.push({ view: spec.view, corner: spec.corner ?? null, error: (error as Error).message });
                continue;
              }
              if (!shot) {
                continue;
              }
              anySuccess = true;
              content.push({ type: "image" as const, data: shot.pngBase64, mimeType: "image/png" });
              viewMeta.push({
                view: framing.view,
                corner: framing.corner ?? null,
                framing,
                position: framing.pos,
                yaw: framing.yaw,
                pitch: framing.pitch,
                fov: shot.fov,
                width: shot.width,
                height: shot.height,
                attempts,
                camera: shot.camera,
                cameraWarnings: shot.cameraWarnings,
                allSectionsRendered: shot.allSectionsRendered,
                stalePossible: shot.stalePossible,
                warning: shot.warning ?? null,
              });
              if (shot.allSectionsRendered === false) {
                hints.push(`${spec.view}: some chunk sections were still compiling; retry with a larger settleTicks.`);
              }
              if (shot.stalePossible) {
                hints.push(`${spec.view}: the view may lag behind recent block changes; verify with query_blocks.`);
              }
              if (shot.cameraWarnings.length > 0) {
                hints.push(`${spec.view}: ${shot.cameraWarnings.join(" ")}`);
              }
              if (isInside && shot.camera.inSolid) {
                hints.push(`${spec.view}: the interior camera is still inside a solid block after retries; adjust inset or corner.`);
              }
            }

            if (!anySuccess) {
              return errorResult("All capture views failed. Check the bbox and camera options.");
            }
            const meta: Record<string, unknown> = {
              multiView: true,
              requestedWidth,
              requestedHeight,
              width: size.width,
              height: size.height,
              scale: size.scale,
              maxTotalPixels,
              views: viewMeta,
            };
            if (hints.length > 0) {
              meta.hint = [...new Set(hints)].join(" ");
            }
            content.push({ type: "text" as const, text: JSON.stringify(meta) });
            return { content };
          }

          const viewName = args.view ?? "iso";
          const isInside = viewName === "inside";
          const width = args.width ?? 1280;
          const height = args.height ?? 720;
          const fov = args.fov ?? (isInside ? 75 : player.fov ?? 70);
          const aspect = width / height;
          let bounds: Bounds | null = null;
          let framing: FramingResult | undefined;
          let eye: [number, number, number];
          let yaw: number;
          let pitch: number;

          if (args.bbox) {
            bounds = boundsFromCorners(args.bbox[0], args.bbox[1]);
            framing = isInside
              ? computeInsideFraming(bounds, {
                  corner: args.corner ?? "auto",
                  inset: args.inset,
                  eyeHeight: args.eyeHeight,
                  player: playerPos,
                })
              : computeFraming(
                  bounds,
                  viewName as ExteriorViewDirection,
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

          let shot: ScreenshotResult | null = null;
          let attempts = 0;
          let inset = args.inset ?? 1;
          let corner: InsideCorner = args.corner ?? "auto";
          while (true) {
            shot = await mod.screenshot({
              pos: eye,
              yaw,
              pitch,
              fov: framing ? fov : args.fov,
              width,
              height,
              maxWidth: args.maxWidth ?? 0,
              settleTicks: args.settleTicks,
            });
            if (!isInside || !bounds || !framing || !shot.camera.inSolid || attempts >= 2) {
              break;
            }
            attempts++;
            if (attempts === 2 && framing.corner) {
              corner = nextInsideCorner(framing.corner);
              inset = args.inset ?? 1;
            } else {
              inset += 0.75;
            }
            framing = computeInsideFraming(bounds, {
              corner,
              inset,
              eyeHeight: args.eyeHeight,
              player: playerPos,
            });
            eye = framing.pos;
            yaw = framing.yaw;
            pitch = framing.pitch;
          }
          if (!shot) {
            return errorResult("Screenshot failed.");
          }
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
            view: framing?.view ?? "camera",
            corner: framing?.corner ?? null,
            attempts,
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
          if (isInside && shot.camera.inSolid) {
            hints.push("The interior camera is still inside a solid block after retries; adjust inset or corner.");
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
        "nothing is undoable, or when the recorded dimension differs from the current dimension. Best effort on servers.",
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
        if (!player.singleplayer && (player.opLevel ?? 0) < 2) {
          warnings.push("Building on a server requires op level 2.");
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
