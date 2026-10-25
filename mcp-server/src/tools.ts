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
import { runBuildScript, type SandboxResult } from "./sandbox.js";
import { sessionToolDefinitions } from "./sessionTools.js";
import { survivalToolkitActive, survivalToolDefinitions } from "./survivalTools.js";
import {
  analyzeTerrain,
  findFlatSites,
  terrainIndex,
  terrainSampleFromResult,
  type FlatSite,
} from "./terrain.js";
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
  TerrainQueryResult,
  TerrainSample,
  WorldSample,
} from "./types.js";

/** Compact cheat sheet embedded in the run_build_script description; the full guide lives in get_scripting_guide. */
const SCRIPT_CHEAT_SHEET = `Write JavaScript. Globals: b (builder), mat (materials), palette, player, console, world (with worldSample), rng/noise2/noise3/fbm2, THREE (three.js core).
Coordinates are absolute block integers; b.origin() is the anchor (default: player block at script start).
Layout-dependent states (stair shape, fence/wall/pane connections) are filled automatically after the script.
Vectors: b.at(x,y,z), .add(dx,dy,dz), .above/.below(n), .north/.south/.east/.west(n).

Shapes: b.set(pos, block), b.box/b.fill(from, to, block), b.hollow, b.walls, b.line, b.sphere, b.cylinder,
  b.cone, b.clear(from, to), b.each(from, to, (pos, ix, iy, iz) => blockSpec)
Components: b.roof({base, size:[w,d], height, type:"gable"|"hip"|"shed"|"pyramid"|"flat", material}),
  b.window({at, facing, width, height, glass, frame}), b.door, b.stairsRun, b.railing, b.column
Fine detail: b.stair/slab/trapdoor/fenceGate/slabRun/stairPath, b.sill/trim/cornice/shutter/hatch/louver/
  balustrade/pergola/trellis/arch, b.mount({at, face}, fn), b.stamp(patternRows, {at, face, legend})
Reuse: b.copyRegion/moveRegion(from, to, {offset, rotate?, mirror?}), b.snapshotRegion (imports world blocks,
  needs worldSample.blocks), b.replaceRecorded, b.group({at, rotate, mirror, repeat}, fn)
Terrain (needs worldSample.terrain with step 1): b.terrain.flatten/smooth/paint
Decorations: b.sign/banner/itemFrame/armorStand/container/flowerPot, raw b.blockData(pos, snbt)/b.entity(...)
Palette & noise: palette.nearest("#c8b28a", {category}), palette.byTag/byCategory/find/random,
  rng(seed), noise2/noise3, fbm2, THREE meshes via b.mesh(root, {thickness})
Example:
  const o = b.origin(); const stone = mat.family("stone_bricks");
  b.box(o, o.add(11, 4, 9), stone); b.clear(o.add(2, 1, 2), o.add(9, 3, 8));
  b.window({at: o.add(3, 1, 0), facing: "south", width: 2, height: 2, glass: "glass_pane"});
  b.roof({base: o.add(-1, 5, -1), size: [13, 11], height: 4, type: "hip", material: mat.family("dark_oak_planks")});

Call get_scripting_guide for the full reference (every helper, options, materials, decorations, three.js).`;

const SCRIPTING_GUIDE = `Write JavaScript. Globals: b (builder), mat (materials), palette, player, console, world, rng/noise2/noise3/fbm2, THREE (three.js core).

Coordinates are absolute block integers. b.origin() is the anchor passed to run_build_script, or the
player's block position at script start when no anchor is given. player.block is always the player's
real block position. The sandbox is synchronous. For terrain-adaptive builds pass worldSample
(heightmap, blocks and/or terrain) to run_build_script; heightmaps are exposed as world.height(x,z),
world.topBlock(x,z) and world.loaded(x,z); block samples add world.getBlock(x,y,z),
world.blocks(from,to) and world.eachBlock(from,to,fn). Query first, then pass an explicit anchor for
reproducible, ground-aligned builds.

Terrain samples (worldSample.terrain) expose ground below vegetation, snow layers and fluids:
world.groundY(x,z), world.surface(x,z), world.waterDepth(x,z), world.biome(x,z),
world.terrainLoaded(x,z). world.height is the highest non-air block and may be a tree canopy or
water, so use world.groundY for foundations. b.terrain.* requires a terrain sample with step 1.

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
  b.meta(value)                                       attach JSON metadata to the tool result (max 64 KB)
  b.count(); b.log("...")

Terrain (requires worldSample.terrain with step 1; call at top level, not inside b.group):
  b.terrain.flatten({from:[x,z], to:[x,z], y?, mode?:"median"|"mean"|"min"|"max",
                     tolerance?=0, edgeBlend?=0, layers?:{top,filler,deep},
                     topDepth?=1, fillerDepth?=3, clearAbove?=0, skipWater?=true})
      y is the final ground surface Y (build floors at y+1). The main region becomes level;
      edgeBlend adds a ring OUTSIDE the region that fades back to natural terrain; the terrain
      sample must cover the region plus this ring. Layers default top=each column's sampled
      surface, filler=top, deep=filler.
  b.terrain.smooth({...same options, iterations?=1, strength?=0.5, tolerance?=1})
      Neighborhood-average the ground before applying; flat areas produce no ops.
  b.terrain.paint({from,to, material, depth?=1, skipWater?=true})
      Replace the top "depth" ground blocks without changing height.
      flatten/smooth/paint return {columns, loaded, modified, filled, carved, painted, cleared,
      skipped:{unloaded,water,tolerance,same}, targetY, mode, ops, warnings}.
      clearAbove clears vegetation up to target+clearAbove; taller columns are reported.
      skipWater leaves water columns untouched; with skipWater:false only targets above the
      local water surface are filled.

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
strategy: "direct" (singleplayer integrated server) or "command" (op level 2 /fill); "none" means building is not
permitted — run_build_script then exports the structure as a Litematica (投影) .litematic projection file instead of
placing it (pass mode:"export" to run_build_script to export even with permission).

Example (anchor [x, groundY, z] is passed to run_build_script):
  const o = b.origin();
  const stone = mat.family("stone_bricks");
  const roofMat = mat.family("dark_oak_planks");
  b.box(o, o.add(11, 4, 9), stone);
  b.clear(o.add(2, 1, 2), o.add(9, 3, 8));
  b.window({at:o.add(3, 1, 0), facing:"south", width:2, height:2, glass:"glass_pane", frame:"dark_oak_planks"});
  b.roof({base:o.add(-1, 5, -1), size:[13, 11], height:4, type:"hip", material:roofMat});

Terrain example (with worldSample.terrain covering the region + edgeBlend):
  const o = b.origin();
  const stats = b.terrain.flatten({
    from: [o.x - 8, o.z - 8], to: [o.x + 20, o.z + 20],
    y: o.y, edgeBlend: 4, clearAbove: 6,
    layers: {top:"grass_block", filler:"dirt", deep:"stone"}
  });
  b.log("levelled " + stats.modified + " columns");`;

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

function decorSummary(dataOps: DataOp[], entityOps: EntityOp[]) {
  const typeCounts = new Map<string, number>();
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

interface ToolDefinitionBase {
  name: string;
  title: string;
  /** One-line summary returned by get_status instead of the full definition. */
  summary: string;
  description: string;
  inputSchema: z.ZodRawShape;
  handler: (args: any) => Promise<CallToolResult>;
}

export interface ToolDefinition extends ToolDefinitionBase {
  /**
   * When the tool is disclosed: "always" (default) for the shared building/query
   * toolkit available while a world is loaded, "survival" for tools that only
   * make sense in a survival-family game mode (survival or adventure), "menu"
   * for the world-session toolkit that acts while NO world is loaded (title
   * screen).
   */
  audience?: "always" | "survival" | "menu";
}

interface ToolSummary {
  name: string;
  title: string;
  summary: string;
}

export function defineTool<S extends z.ZodRawShape>(definition: {
  name: string;
  title: string;
  summary: string;
  description: string;
  inputSchema: S;
  handler: (args: z.infer<z.ZodObject<S>>) => Promise<CallToolResult>;
} & Partial<Pick<ToolDefinition, "audience">>): ToolDefinition {
  return definition as ToolDefinition;
}

interface BuildDeliveryOptions {
  mod: ModClient;
  player: PlayerState;
  palette: Palette;
  result: SandboxResult;
  worldMeta?: Record<string, unknown>;
  sampleWarnings: string[];
  dryRun?: boolean;
  preview?: {
    size?: number;
    view?: "iso" | "back" | "top";
    html?: boolean;
    focus?: { from: [number, number, number]; to: [number, number, number] };
    context?: boolean;
    contextRadius?: number;
  };
  jobTimeoutSeconds?: number;
  exportLitematic?: boolean;
  litematicName?: string;
  extraHints?: string[];
  extraResponse?: Record<string, unknown>;
}

async function deliverBuildResult(options: BuildDeliveryOptions): Promise<CallToolResult> {
  const {
    mod,
    player,
    palette,
    result,
    worldMeta,
    sampleWarnings,
    dryRun,
    preview,
    jobTimeoutSeconds,
    exportLitematic,
    litematicName,
    extraHints = [],
    extraResponse = {},
  } = options;

  const summary = summarizeOps(
    result.ops,
    result.stats.duplicateWrites,
    result.stats.internalOverwrites,
  );
  const overlap = playerOverlap(result.bbox, player, result.ops);
  const warnings = [
    ...dryRunWarnings(summary, overlap),
    ...sampleWarnings,
    ...(result.autoState?.warnings ?? []),
  ];
  const decor = decorSummary(result.dataOps, result.entityOps);

  if (result.error) {
    return textResult({
      dryRun: Boolean(dryRun),
      ...extraResponse,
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
      warnings: [...warnings, "The script threw; no blocks or decorations were placed.", ...extraHints],
      logs: result.logs,
      hint: "Fix the script error and retry.",
    });
  }
  if (result.ops.length === 0 && result.dataOps.length === 0 && result.entityOps.length === 0) {
    return textResult({
      ...extraResponse,
      message: "The script produced no blocks or decorations.",
      origin: result.origin,
      anchorApplied: result.anchorApplied,
      bbox: result.bbox,
      playerBlock: result.playerBlock,
      worldSample: worldMeta,
      stats: result.stats,
      autoState: result.autoState,
      logs: result.logs,
      ...(extraHints.length > 0 ? { hint: extraHints.join(" ") } : {}),
    });
  }
  if (preview) {
    const previewView = preview.view ?? "iso";
    const previewFocus = preview.focus
      ? boundsFromCorners(preview.focus.from, preview.focus.to)
      : undefined;
    if (result.ops.length === 0) {
      return textResult({
        preview: true,
        ...extraResponse,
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
          "re-run with mode:\"place\" to place them, then verify with capture_view, query_blocks includeData or query_entities.",
      });
    }
    let contextOps: Op[] | undefined;
    let contextMeta: Record<string, unknown> | undefined;
    const previewHints: string[] = [...extraHints];
    if (preview.context) {
      const contextBase = previewFocus ?? result.bbox;
      if (!contextBase) {
        previewHints.push("previewContext was requested but the build has no bounds to sample around.");
      } else {
        const region = expandBounds(contextBase, preview.contextRadius ?? 4);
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
    const rendered = renderIsometric(result.ops, palette, {
      size: preview.size ?? 768,
      view: previewView,
      focus: previewFocus,
      contextOps,
    });
    const htmlPreview = preview.html
      ? writeHtmlPreview(result.ops, palette, { focus: previewFocus, contextOps })
      : null;
    const response: Record<string, unknown> = {
      preview: true,
      ...extraResponse,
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
        width: rendered.width,
        height: rendered.height,
        scale: rendered.scale,
        visibleBlocks: rendered.visibleBlocks,
        totalBlocks: rendered.totalBlocks,
        contextBlocks: rendered.contextBlocks,
      },
      htmlPreview,
      logs: result.logs,
    };
    const hints: string[] = [
      "This is a preview; no blocks were placed. Re-run with mode:\"place\" to build.",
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
    if (preview.html) {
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
        { type: "image" as const, data: rendered.png.toString("base64"), mimeType: "image/png" },
        { type: "text" as const, text: JSON.stringify(response, null, 2) },
      ],
    };
  }
  if (dryRun) {
    const response: Record<string, unknown> = {
      dryRun: true,
      ...extraResponse,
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
    const hints: string[] = [...extraHints];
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

  const canPlace = player.strategy === "direct" || player.strategy === "command";
  if (exportLitematic || !canPlace) {
    const reason = exportLitematic ? "requested" : "no_permission";
    let exported;
    try {
      exported = await mod.exportLitematic(
        { ops: result.ops, dataOps: result.dataOps, entityOps: result.entityOps },
        { name: litematicName },
        (jobTimeoutSeconds ?? 120) * 1000,
      );
    } catch (error) {
      return errorResult(`Litematic export failed: ${(error as Error).message}`);
    }
    const exportWarnings = [...new Set([...warnings, ...(exported.warnings ?? [])])];
    const response: Record<string, unknown> = {
      exported: true,
      exportReason: reason,
      litematic: {
        name: exported.name,
        file: exported.file,
        bytes: exported.bytes,
        blocks: exported.blocks,
        nonAir: exported.nonAir,
        tileEntities: exported.tileEntities,
        entities: exported.entities,
        paletteSize: exported.paletteSize,
        size: [exported.sizeX, exported.sizeY, exported.sizeZ],
        origin: exported.origin,
        bbox: exported.bbox,
        litematicaInstalled: exported.litematica,
        projectionLoaded: exported.projectionLoaded,
        ...(exported.projectionNote ? { projectionNote: exported.projectionNote } : {}),
      },
      ...extraResponse,
      blocks: summary.blocks,
      nonAir: summary.nonAir,
      air: summary.air,
      counts: summary.counts,
      distinct: summary.distinct,
      strategy: player.strategy,
      origin: result.origin,
      anchorApplied: result.anchorApplied,
      bbox: result.bbox,
      playerBlock: result.playerBlock,
      playerOverlap: overlap,
      decor,
      autoState: result.autoState,
      worldSample: worldMeta,
      warnings: exportWarnings,
      logs: result.logs,
    };
    const hints: string[] = [...extraHints];
    if (reason === "no_permission") {
      hints.push(
        "The game reports no build permission (strategy \"none\": multiplayer without op level 2), so no blocks were placed. " +
          "The structure was exported as a Litematica (投影) projection file instead.",
      );
    } else {
      hints.push("The structure was exported as a Litematica (投影) projection file; nothing was placed in the world.");
    }
    if (exported.projectionLoaded) {
      hints.push(
        "The projection is already loaded in Litematica at its intended position " +
          `(${exported.origin.join(", ")}); enable Litematica rendering to preview it in-world.`,
      );
    } else if (exported.litematica) {
      hints.push(
        "Litematica is installed but the projection was not loaded automatically " +
          `(${exported.projectionNote ?? "unknown reason"}); open the Litematica Load Schematics menu and select ${exported.name}.`,
      );
    } else {
      hints.push(
        "Litematica is not installed in this game instance. Install it (with Malilib) and load " +
          `${exported.file} from the Load Schematics menu, or copy that file to another instance. ` +
          "The player can then preview it, paste it in creative, or build it by hand/printer.",
      );
    }
    if ((exported.invalid ?? 0) > 0) {
      hints.push(`${exported.invalid} invalid block entries were dropped.`);
    }
    if (decor.entityOps > 0) {
      hints.push(`${decor.entityOps} decoration entities are included in the projection file.`);
    }
    if (!result.anchorApplied) {
      hints.push(
        "No anchor was provided; b.origin() was the player position snapshot at script start. " +
          "Pass anchor for reproducible exports.",
      );
    }
    if (exportWarnings.length > 0) {
      hints.push(...exportWarnings);
    }
    if (hints.length > 0) {
      response.hint = hints.join(" ");
    }
    return textResult(response);
  }

  if (player.strategy === "command" && result.entityOps.length > 0) {
    return errorResult(
      "Decoration entities (item frames, armor stands, paintings, …) require the direct singleplayer strategy. " +
        "Run the script in a singleplayer world, move the entity part to run_command /summon, " +
        'or use mode:"export" to export the whole structure (entities included) as a projection file.',
    );
  }
  const job = await mod.runJob(
    { ops: result.ops, dataOps: result.dataOps, entityOps: result.entityOps },
    (jobTimeoutSeconds ?? 120) * 1000,
    { origin: result.origin, bbox: result.bbox },
  );
  const mergedWarnings = [...new Set([...warnings, ...(job.warnings ?? [])])];
  const response: Record<string, unknown> = {
    ...job,
    ...extraResponse,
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
  const hints: string[] = [...extraHints];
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
}

const MAX_TERRAFORM_SAMPLES = 65_536;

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

function pickTerraformGround(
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

function worldToolDefinitions(mod: ModClient): ToolDefinition[] {
  return [
    // World-session toolkit (title screen: save list, create/open/connect; leave_world is in-world)
    ...sessionToolDefinitions(mod),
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
        "renders an isometric PNG without placing (previewView iso/back/top, previewFocus, previewContext, previewHtml); " +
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
          .enum(["iso", "back", "top"])
          .optional()
          .describe("Preview camera: iso (default), back (opposite side) or top (floor plan)"),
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
          let worldSample: WorldSample | undefined;
          const sampleWarnings: string[] = [];
          let blockSampleMeta: Record<string, unknown> | undefined;
          let terrainSampleMeta: Record<string, unknown> | undefined;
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
                return errorResult("World block sample failed: the mod did not return a compact block sample");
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
          if (args.worldSample?.terrain) {
            const request = args.worldSample.terrain;
            try {
              const sampled = await mod.worldQuery(
                {
                  kind: "terrain",
                  ...request,
                },
                60_000,
              );
              if (sampled.kind !== "terrain") {
                return errorResult("World terrain sample failed: the mod did not return a terrain sample");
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
              return errorResult(`World terrain sample failed: ${(error as Error).message}`);
            }
          }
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
                  html: Boolean(args.previewHtml),
                  focus: args.previewFocus,
                  context: args.previewContext ?? true,
                  contextRadius: args.previewContextRadius,
                }
              : undefined,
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
        previewView: z.enum(["iso", "back", "top"]).optional().describe("Preview camera (default iso)"),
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

          let sample: TerrainSample;
          try {
            const sampled = await mod.worldQuery(
              {
                kind: "terrain",
                from: [region.sampleX1, region.sampleZ1],
                to: [region.sampleX2, region.sampleZ2],
                step: 1,
                maxSamples: MAX_TERRAFORM_SAMPLES,
                includeBiome: false,
                maxScanDepth: 96,
              },
              60_000,
            );
            if (sampled.kind !== "terrain") {
              return errorResult("Terrain sample failed: the mod did not return a terrain sample");
            }
            sample = terrainSampleFromResult(sampled);
          } catch (error) {
            return errorResult(`Terrain sample failed: ${(error as Error).message}`);
          }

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
                  html: Boolean(args.previewHtml),
                  focus: args.previewFocus,
                  context: args.previewContext ?? true,
                  contextRadius: args.previewContextRadius,
                }
              : undefined,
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

    defineTool({
      name: "get_scripting_guide",
      title: "Get scripting guide",
      summary: "Full JavaScript DSL reference for run_build_script scripts.",
      description:
        "Returns the full DSL reference for run_build_script: every b builder helper (shapes, building components, " +
        "fine detail, regions, groups, terrain), mat/palette materials, world samples, decorations (signs, item frames, " +
        "armor stands, containers) and three.js meshes. Read this once before writing nontrivial scripts; the " +
        "run_build_script description carries only a cheat sheet.",
      inputSchema: {},
      async handler() {
        return textResult({ guide: SCRIPTING_GUIDE });
      },
    }),

    defineTool({
      name: "get_job_history",
      title: "Get job history",
      summary: "Recent build/undo/export jobs with status and undo depth.",
      description:
        "Returns recent build, undo and litematic-export jobs (newest first) with status, origin, bbox, placed/skipped counts, " +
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
            const result = await mod.worldQuery(
              {
                kind: "terrain",
                from: args.from,
                to: args.to,
                step: 1,
                maxSamples: MAX_TERRAFORM_SAMPLES,
                includeBiome: false,
              },
              60_000,
            );
            if (result.kind !== "terrain") {
              return errorResult("Ground heightmap failed: the mod did not return a terrain sample");
            }
            const sample = terrainSampleFromResult(result);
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

    defineTool({
      name: "get_palette",
      title: "Get block palette",
      summary: "Block palette with average colours; optional nearest-colour search via hex.",
      description:
        "Returns blocks with their average texture colour, category and tags, extracted at runtime from vanilla + installed mods + resource packs. " +
        "Use category/tag filters to keep the list small. Pass hex to instead get the blocks whose average colour is " +
        "closest to that colour (CIELAB distance, sorted, with a distance field) — the palette is also available inside " +
        "build scripts as palette.nearest/palette.find.",
      inputSchema: {
        hex: z
          .string()
          .optional()
          .describe("Target colour, e.g. #ff8800 — switches the tool to nearest-colour search"),
        k: z.number().int().min(1).max(50).optional().describe("Number of nearest-colour results (default 8, hex only)"),
        category: z.string().optional().describe("e.g. wool, concrete, planks, terracotta, stone, other"),
        tag: z.string().optional().describe("Block tag, e.g. minecraft:wool"),
        limit: z.number().int().min(1).max(1000).optional().describe("Max entries (default 100, listing mode only)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const palette = await mod.getPalette();
          const filtered = filterPalette(palette, args.category, args.tag);
          if (args.hex) {
            const target = parseHex(args.hex);
            const scored = filtered
              .map((entry) => ({ ...entry, distance: labDistance(target, parseHex(entry.hex)) }))
              .sort((a, b) => a.distance - b.distance)
              .slice(0, args.k ?? 8)
              .map((entry) => ({
                id: entry.id,
                hex: entry.hex,
                category: entry.category,
                distance: Number(entry.distance.toFixed(2)),
              }));
            return textResult({ target: args.hex, matched: filtered.length, results: scored });
          }
          return textResult({
            totalBlocks: palette.blocks.length,
            totalRegistryBlocks: palette.allBlocks.length,
            matched: filtered.length,
            categories: categorySummary(palette),
            blocks: filtered.sort((a, b) => a.id.localeCompare(b.id)).slice(0, args.limit ?? 100),
          });
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "get_player_state",
      title: "Get player state",
      summary: "Player position, dimension, permission, job progress and undo depth.",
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
      summary: "Run a Minecraft command as the player and capture its feedback.",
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
      summary: "Offscreen freecam screenshots (free camera, bbox framing or multi-view).",
      description:
        "Takes a screenshot through a detached freecam (the player's position and view are NOT changed, " +
        "and the free camera view is not shown on screen). The frame is rendered offscreen at width x height, " +
        "independent of the window size; maxWidth can optionally downscale the final image. The result reports FOV, " +
        "camera safety and whether all chunk sections finished compiling.\n" +
        'mode selects how the camera is set up: "camera" (default) uses the player\'s eye position and view, or an ' +
        'explicit pos/lookAt/yaw/pitch; "framing" auto-frames a build from bbox + view (south/north/east/west/top/' +
        'iso/inside; "inside" places the camera at eye height just inside a bbox corner, looking across the room — ' +
        'corner/eyeHeight/inset tune it); "multi" captures up to 6 angles in one call from bbox + views ' +
        "(rendered at 960x540 by default, maxTotalPixels budget). " +
        "Use query_blocks includeData / query_entities for authoritative decoration verification.",
      inputSchema: {
        mode: z
          .enum(["camera", "framing", "multi"])
          .optional()
          .describe(
            "camera (default): player eye or explicit pos/lookAt/yaw/pitch; framing: bbox + view auto-framing " +
              "(includes view 'inside'); multi: bbox + views for several angles in one call",
          ),
        pos: z.tuple([z.number(), z.number(), z.number()]).optional().describe('Camera position [x,y,z] (mode:"camera")'),
        lookAt: z.tuple([z.number(), z.number(), z.number()]).optional().describe('Point to look at [x,y,z] (mode:"camera")'),
        bbox: z
          .tuple([
            z.tuple([z.number().int(), z.number().int(), z.number().int()]),
            z.tuple([z.number().int(), z.number().int(), z.number().int()]),
          ])
          .optional()
          .describe('Build bounds as two opposite corners [[x,y,z],[x,y,z]] (required for framing and multi)'),
        view: z
          .enum(["south", "north", "east", "west", "top", "iso", "inside"])
          .optional()
          .describe('View direction for bbox framing (mode:"framing", default iso); "inside" is an interior eye-level view'),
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
          .describe('Angles to capture in one call (mode:"multi", requires bbox)'),
        corner: z
          .enum(["auto", "nw", "ne", "sw", "se"])
          .optional()
          .describe("Interior camera corner for view:'inside' (default auto = nearest to player)"),
        eyeHeight: z.number().min(0.1).max(8).optional().describe("Interior camera eye height above the floor (default 1.6)"),
        inset: z.number().min(0.25).max(8).optional().describe("Interior camera inset from the wall (default 1)"),
        padding: z.number().min(1).max(3).optional().describe("Framing distance multiplier (default 1.15)"),
        fov: z.number().int().min(30).max(110).optional().describe("Temporary vertical FOV for the capture"),
        width: z.number().int().min(64).max(8192).optional().describe("Render width in pixels (default 1280, or 960 for multi)"),
        height: z.number().int().min(64).max(8192).optional().describe("Render height in pixels (default 720, or 540 for multi)"),
        maxWidth: z.number().int().min(0).max(8192).optional().describe("Optional final downscale cap (0 or omitted = no additional downscale)"),
        maxTotalPixels: z
          .number()
          .int()
          .min(250_000)
          .max(5_000_000)
          .optional()
          .describe('Pixel budget for multi (default 2,200,000); dimensions shrink to fit'),
        settleTicks: z.number().int().min(1).max(20).optional().describe("Minimum offscreen render passes before grabbing (default 4, or 8 when paused)"),
        yaw: z.number().optional().describe('Camera yaw in degrees, 0 = +Z, 90 = -X (mode:"camera")'),
        pitch: z.number().optional().describe('Camera pitch in degrees (mode:"camera")'),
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
          const mode = args.mode ?? (args.views ? "multi" : args.bbox ? "framing" : "camera");
          if (mode === "camera") {
            if (args.bbox || args.views || args.view !== undefined) {
              return errorResult('bbox/views/view are not valid with mode:"camera"; use mode:"framing" or "multi".');
            }
          } else {
            if (explicitCamera) {
              return errorResult(`pos/lookAt/yaw/pitch are not valid with mode:"${mode}"; use mode:"camera".`);
            }
            if (!args.bbox) {
              return errorResult(`mode:"${mode}" requires bbox.`);
            }
            if (mode === "framing" && args.views) {
              return errorResult('views belongs to mode:"multi".');
            }
            if (mode === "multi" && !args.views) {
              return errorResult('mode:"multi" requires views (1-6 view specs).');
            }
          }

          if (mode === "multi") {
            const viewSpecs = args.views!;
            const bounds = boundsFromCorners(args.bbox![0], args.bbox![1]);
            const requestedWidth = args.width ?? 960;
            const requestedHeight = args.height ?? 540;
            const maxTotalPixels = args.maxTotalPixels ?? 2_200_000;
            const size = fitMultiViewSize(requestedWidth, requestedHeight, viewSpecs.length, maxTotalPixels);
            const content: CallToolResult["content"] = [];
            const viewMeta: Array<Record<string, unknown>> = [];
            const hints: string[] = [];
            let anySuccess = false;

            for (const spec of viewSpecs) {
              const isInside = spec.view === "inside";
              const fov = spec.fov ?? args.fov ?? (isInside ? 75 : player.fov ?? 70);
              const aspect = size.width / size.height;
              let corner: InsideCorner = spec.corner ?? args.corner ?? "auto";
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
                viewMeta.push({ view: spec.view, corner: (spec.corner ?? args.corner) ?? null, error: (error as Error).message });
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
              mode: "multi",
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

          if (mode === "framing") {
            bounds = boundsFromCorners(args.bbox![0], args.bbox![1]);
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
            mode,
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
      summary: "Undo the most recent build (repeatable, up to 10 jobs).",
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
      summary: "Cancel the running build job and clear queued jobs.",
      description: "Stops the active build job (and clears queued jobs). Omit jobId to cancel whatever is running.",
      inputSchema: {
        jobId: z
          .string()
          .optional()
          .describe("Cancel only this queued job id (from get_job_history/get_player_state); omit to cancel the running job and clear the queue"),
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

    // Survival-mode toolkit (movement, combat, inventory, digging, item use)
    ...survivalToolDefinitions(mod),
  ];
}

/** World tools split by disclosure audience: the title-screen session toolkit, the shared build toolkit and the survival-only toolkit. */
export interface RegisteredWorldTools {
  menu: RegisteredTool[];
  build: RegisteredTool[];
  survival: RegisteredTool[];
}

export function registerWorldTools(server: McpServer, mod: ModClient): RegisteredWorldTools {
  const registered: RegisteredWorldTools = { menu: [], build: [], survival: [] };
  for (const tool of worldToolDefinitions(mod)) {
    const handle = server.registerTool(
      tool.name,
      { title: tool.title, description: tool.description, inputSchema: tool.inputSchema },
      (args) => tool.handler(args),
    );
    if (tool.audience === "menu") {
      registered.menu.push(handle);
    } else if (tool.audience === "survival") {
      registered.survival.push(handle);
    } else {
      registered.build.push(handle);
    }
  }
  return registered;
}

/**
 * One-line summaries of the world tools. With survival:false the survival-only
 * toolkit (movement/combat/inventory/digging) is omitted — get_status lists it
 * only while the player is in a survival-family game mode. With menuOnly:true
 * only the title-screen session toolkit is listed.
 */
export function describeWorldTools(
  mod: ModClient,
  options: { survival?: boolean; menuOnly?: boolean } = {},
): ToolSummary[] {
  const includeSurvival = options.survival ?? true;
  return worldToolDefinitions(mod)
    .filter((tool) =>
      options.menuOnly
        ? tool.audience === "menu"
        : tool.audience !== "menu" && (includeSurvival || tool.audience !== "survival"),
    )
    .map((tool) => ({
      name: tool.name,
      title: tool.title,
      summary: tool.summary,
    }));
}

const OFFLINE_HINT =
  "Minecraft is not reachable. Start the game with the mcp-for-minecraft mod, enter a world, " +
  "then call get_status again.";

export function registerStatusTool(
  server: McpServer,
  mod: ModClient,
  enableWorldTools: (player: PlayerState | null) => void,
  eagerTools = false,
): void {
  server.registerTool(
    "get_status",
    {
      title: "Get bridge status",
      description: eagerTools
        ? "Checks whether Minecraft is running and whether a world is loaded. " +
          "All tools are registered at startup, so no unlocking step is needed; this only reports readiness."
        : "Call this first. Checks whether Minecraft is running and whether a world is loaded. With a world " +
          "loaded it enables the building tools (plus the survival toolkit in survival-family game modes); at " +
          "the title screen it instead enables the world-session tools (list_worlds/create_world/open_world/" +
          "connect_server) so the agent can enter a world by itself. Call it again whenever the game state " +
          "changes.",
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
          enableWorldTools(null);
          status.toolsEnabled = true;
          status.menuToolkit = "enabled";
          status.tools = describeWorldTools(mod, { menuOnly: true });
          status.hint =
            "Minecraft is running at the title screen. The world-session tools above are now enabled: list_worlds " +
            "lists saves, create_world makes a new one (adjustable world type), open_world enters an existing save, " +
            "connect_server joins multiplayer. Once a world is joined, call get_status again to switch to the " +
            "building tools; leave_world returns here.";
          return textResult(status);
        }
        status.menuToolkit = "hidden";
        const gameMode = player.gameMode
          ?? (player.creative ? "creative" : player.spectator ? "spectator" : "survival");
        const survivalActive = survivalToolkitActive(player);
        enableWorldTools(player);
        status.toolsEnabled = true;
        status.gameMode = gameMode;
        status.survivalToolkit = eagerTools || survivalActive ? "enabled" : "hidden";
        const warnings: string[] = [];
        if (!player.singleplayer && (player.opLevel ?? 0) < 2) {
          warnings.push(
            "Building on a server requires op level 2; run_build_script/edit_terrain will instead export a " +
              "Litematica (投影) .litematic projection file the player can preview or hand-build.",
          );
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
        status.tools = describeWorldTools(mod, { survival: eagerTools || survivalActive });
        if (eagerTools) {
          status.hint =
            `All tools are registered (game mode: ${gameMode}); the survival toolkit is meant for ` +
            "survival/adventure play.";
        } else if (survivalActive) {
          status.hint =
            `The tools listed above are now enabled; the survival toolkit matches game mode ${gameMode}. ` +
            "Switching game mode takes effect on the next get_status call (stop_actions stays available meanwhile).";
        } else {
          status.hint =
            `The tools listed above are now enabled for ${gameMode} play. The survival toolkit (movement, combat, ` +
            "inventory, digging) is hidden in this game mode; switch to survival (/gamemode survival) and call " +
            "get_status again to unlock it.";
        }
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
