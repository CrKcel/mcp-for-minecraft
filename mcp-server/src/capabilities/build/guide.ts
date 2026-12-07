import type { ModClient } from "../../core/modClient.js";
import { defineTool, type ToolDefinition } from "../../shared/toolkit.js";
import { textResult } from "../../shared/toolResults.js";

export const SCRIPT_CHEAT_SHEET = `Write JavaScript. Globals: b (builder), mat (materials), palette, player, console, world (with worldSample), params (project params), rng/noise2/noise3/fbm2, THREE (three.js core).
Coordinates are absolute block integers; always pass an explicit anchor [x,y,z] for b.origin() so builds stay decoupled from player movement (never teleport the player during creative builds; remind the player not to move far away so chunks stay loaded).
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

export const SCRIPTING_GUIDE = `Write JavaScript. Globals: b (builder), mat (materials), palette, player, console, world, params (read-only project params), rng/noise2/noise3/fbm2, THREE (three.js core).

Coordinates are absolute block integers. Always pass an explicit anchor [x,y,z] to run_build_script so
b.origin() is decoupled from the player's position (omitting anchor only falls back to the player's block
at script start). Do not anchor creative builds to player.block or move/teleport the player during
construction; remind the player not to move far away while building so target chunks stay loaded.
The sandbox is synchronous. For terrain-adaptive builds pass worldSample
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
  b.log("levelled " + stats.modified + " columns");

World Overlay, Masks & Minimal Diff (when worldSample.blocks is provided):
  b.peek(pos) -> block spec | null   // reads script writes first, then worldSample.blocks
  b.isAir(pos) / b.isSolid(pos) / b.isFluid(pos)
  b.withMask(mask, fn)               // mask: "onlyAir" | "replace" | "keep" | {onlyAir?, replace?, keep?, inside?, predicate?, allowBlockEntities?} | (existing, pos)=>bool
  b.diffOnly(bool)                   // auto-prune ops identical to worldSample.blocks (default true)
  world.blockEntities() / world.isBlockEntity(pos)
  b.allowOverwriteBlockEntities(bool) // default false: refuses accidental overwrite of chests/signs/etc.

Composable Heightfield Pipeline:
  const hf = b.heightfield({from?, to?, source?:"terrain"|"heightmap"|"flat", baseY?:64});
  hf.raise(dy, opts?).lower(dy, opts?).set(y, opts?).noise({amplitude, scale?, octaves?, seed?})
    .terrace({step, sharpness?, offset?}).smooth({iterations?, radius?}).clamp(minY, maxY)
    .path(points, {width?, bankWidth?, depth?, targetY?}).map((y, x, z, initY)=>y);
  hf.get(x,z) / hf.heightAt(x,z) / hf.slope(x,z) / hf.aspect(x,z)
  hf.apply({top?, sub?, subDepth?, fill?, cliff?, cliffSlope?, snowY?, beachY?, waterY?, layers?, clearAbove?})

3D SDF & Tunnel Carving:
  b.sdf.sphere/box/cylinder/capsule/plane/torus(...)
  b.sdf.union/intersect/subtract/smoothUnion/smoothSubtract/noiseWarp/shell/translate/scale(...)
  b.sdf.sample(field, from, to, blockOrFn, {threshold?, shellOnly?, shellThickness?})
  b.carveTunnel({points, radius?, height?, shape?:"arch"|"circle"|"box", smooth?, noise?, lining?, floor?, lights?})

Terrain Coupling, Remodeling & Prefabs:
  b.foundation({from, to, y?, style?:"solid"|"piers"|"skirt"|"retaining", material?, spacing?, heightfield?, maxDepth?, embed?})
  b.onSurface(x, z, (pos, surfaceY)=>{}, {heightfield?, offsetY?:1})
  b.drapePath(points, {width?, material?, border?, support?, clearHeight?, heightfield?})
  b.retheme(from, to, mappingOrFamilyPairOrFn, {preserveState?:true})
  b.cutOpening({at, width, height, depth?, facing?, shape?:"rect"|"arch", frame?, sill?, fill?:"air"})
  world.selectConnected(seed, {mode?:"same"|"exact"|"nonAir"|"predicate", connectivity?:6|26, maxBlocks?, bounds?})
  world.analyzeStructure(from?, to?) // floors, facade planes, bbox
  world.terrainLayers(x, z)          // multi-layer surfaces when worldSample.terrain.includeLayers:true
  b.prefabs() / b.prefab(name) / b.placePrefab(name, pos, {rotate?, mirror?, anchor?:"corner"|"center", replace?})
  // run_build_script options: repairBoundary:true, previewDiff:"highlight"|"only", previewClip:{axis,min?,max?}, prefabs:{name:path}

Iterative Build Projects (stateful multi-turn builds, persisted on disk):
  Pass project:"<id>" to run_build_script to work in revisions instead of stateless one-shot scripts:
  - action:"iterate" (default): merge params/prelude/modules (only send changed modules; null deletes a module),
    compile all enabled modules in order, save a new immutable rev, and preview/dryRun/place/export.
  - Cross-module anchors & parts:
      params.<key>                         // read-only shared parameters
      b.mark(name, posOrJson) / b.mark(name) / b.marks()  // Vec marks re-hydrate as Vec for .add()/.above()
      b.part(subName, fn)                  // attribute sub-components (e.g. "roof/dormer") & detect partOverwrites
  - Revision diff & baselines:
      baseline:"v1-shell"                  // tag current/target rev; action:"baseline" to tag later
      compareTo:"applied"|"previous"|rev|"baseline" + previewDiff:"highlight"|"only"
      onlyModules:["shell","roof"]         // isolate specific modules in mode:"preview"
      action:"inspect" (includeCode:true or module:"roof") | action:"diff" | action:"checkout"
      action:"apply" (incremental diff sync: restores removed blocks to pre-build world baseline & removes stale entities)
      action:"teardown" (restores entire site to world baseline & removes tracked entities) | action:"list" | action:"delete"`;

export function guideToolDefinitions(_mod: ModClient): ToolDefinition[] {
  return [
    defineTool({
      name: "get_scripting_guide",
      title: "Get scripting guide",
      audience: "creative",
      summary: "Full JavaScript DSL reference for run_build_script scripts.",
      description:
        "Return the full JavaScript DSL reference for run_build_script (shapes, components, detail helpers, " +
        "materials, terrain, decorations, world samples, and THREE meshes).",
      inputSchema: {},
      async handler() {
        return textResult({ guide: SCRIPTING_GUIDE });
      },
    }),
  ];
}
