import type { Bounds, Op, Palette, PaletteEntry, WorldSample } from "./types.js";

/**
 * Host-side derived-state pass. It fills properties that depend on the final
 * layout (stair shapes, fence/wall/pane connections) so the preview and both
 * placement strategies see exactly the same states.
 *
 * Explicit properties are never overwritten; only missing derived values are
 * filled. Neighbouring world blocks can participate through worldSample.blocks.
 */

export interface AutoStateStats {
  shapes: number;
  connections: number;
  blocksChanged: number;
  boundarySensitive: number;
  warnings: string[];
}

export interface StateSolverOptions {
  palette: Palette;
  world?: WorldSample | null;
  autoState?: boolean;
  bbox?: Bounds | null;
}

interface ParsedState {
  base: string;
  props: Record<string, string>;
}

interface StateSource {
  get(x: number, y: number, z: number): ParsedState | null;
  getSpec(x: number, y: number, z: number): string | null;
}

const DIRS = ["north", "east", "south", "west"] as const;
type Dir = (typeof DIRS)[number];

const DELTA: Record<Dir, [number, number]> = {
  north: [0, -1],
  east: [1, 0],
  south: [0, 1],
  west: [-1, 0],
};

const COUNTER_CLOCKWISE: Record<Dir, Dir> = {
  north: "west",
  west: "south",
  south: "east",
  east: "north",
};

const OPPOSITE: Record<Dir, Dir> = {
  north: "south",
  east: "west",
  south: "north",
  west: "east",
};

const NON_FULL_PATTERN =
  /(_stairs|_slab|_fence|_fence_gate|_wall|_pane|_bars|_door|_trapdoor|_carpet|_button|_pressure_plate|_sign|_banner|_torch|_lantern|_chain|_ladder|_pot|_rail|_sapling|_flower|_coral_fan|_candle)$/;

function parseStateSpec(spec: string): ParsedState | null {
  if (typeof spec !== "string" || !spec) {
    return null;
  }
  const bracket = spec.indexOf("[");
  const base = bracket < 0 ? spec : spec.slice(0, bracket);
  const props: Record<string, string> = {};
  if (bracket >= 0) {
    if (!spec.endsWith("]")) {
      return null;
    }
    const body = spec.slice(bracket + 1, -1);
    if (body) {
      for (const pair of body.split(",")) {
        const eq = pair.indexOf("=");
        if (eq <= 0) {
          continue;
        }
        props[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
      }
    }
  }
  return { base, props };
}

function formatState(base: string, props: Record<string, string>): string {
  const keys = Object.keys(props).sort();
  if (keys.length === 0) {
    return base;
  }
  return `${base}[${keys.map((key) => `${key}=${props[key]}`).join(",")}]`;
}

function isStairs(entry: PaletteEntry | undefined, base: string): boolean {
  return base.endsWith("_stairs") || entry?.tags.includes("minecraft:stairs") === true;
}

function isFence(entry: PaletteEntry | undefined, base: string): boolean {
  if (base.endsWith("_fence_gate")) {
    return false;
  }
  return base.endsWith("_fence") || entry?.tags.includes("minecraft:fences") === true;
}

function isFenceGate(entry: PaletteEntry | undefined, base: string): boolean {
  return base.endsWith("_fence_gate") || entry?.tags.includes("minecraft:fence_gates") === true;
}

function isWall(entry: PaletteEntry | undefined, base: string): boolean {
  return base.endsWith("_wall") || entry?.tags.includes("minecraft:walls") === true;
}

function isPane(base: string): boolean {
  return base.endsWith("_pane") || base === "minecraft:glass_pane";
}

function isBars(base: string): boolean {
  return base.endsWith("_bars");
}

function isGlassBlock(base: string): boolean {
  return base === "minecraft:glass" || (base.endsWith("_glass") && !isPane(base));
}

// In modern vanilla, FenceBlock connects to any fence regardless of material
// (nether brick fences connect to oak fences and so on), so no wooden/non-wooden
// distinction is needed.
function schemaAllows(entry: PaletteEntry | undefined, prop: string, value: string): boolean {
  const values = entry?.props?.[prop];
  return !values || values.includes(value);
}

function isFullBlock(entry: PaletteEntry | undefined, base: string): boolean {
  if (!entry) {
    // Block came from worldSample and is not in the job palette. Fall back to a
    // name heuristic so fences/walls/panes/stairs still react to existing world
    // blocks; returning false here would make every world neighbour invisible.
    return !NON_FULL_PATTERN.test(base);
  }
  if (entry.full !== undefined) {
    return entry.full;
  }
  if (entry.tags.length > 0) {
    if (
      entry.tags.includes("minecraft:stairs") ||
      entry.tags.includes("minecraft:slabs") ||
      entry.tags.includes("minecraft:fences") ||
      entry.tags.includes("minecraft:fence_gates") ||
      entry.tags.includes("minecraft:walls") ||
      entry.tags.includes("minecraft:doors") ||
      entry.tags.includes("minecraft:trapdoors") ||
      entry.tags.includes("minecraft:leaves") ||
      entry.tags.includes("minecraft:banners") ||
      entry.tags.includes("minecraft:buttons") ||
      entry.tags.includes("minecraft:pressure_plates") ||
      entry.tags.includes("minecraft:fire") ||
      entry.tags.includes("minecraft:candles")
    ) {
      return false;
    }
  }
  return !NON_FULL_PATTERN.test(base);
}

function horizontalFacing(value: string | undefined): Dir {
  return DIRS.includes(value as Dir) ? (value as Dir) : "north";
}

function halfOf(state: ParsedState): string {
  return state.props.half ?? "bottom";
}

function axisOf(direction: Dir): "x" | "z" {
  return direction === "east" || direction === "west" ? "x" : "z";
}

function keyOf(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

function buildSources(ops: Op[], world: WorldSample | null | undefined): {
  source: StateSource;
  contextSize: number;
} {
  const opMap = new Map<string, Op>();
  for (const op of ops) {
    opMap.set(keyOf(op.x, op.y, op.z), op);
  }

  const context = new Map<string, string>();
  const sample = world?.blocks;
  if (sample) {
    const { blockTable, cells } = sample;
    for (let i = 0; i < cells.length; i++) {
      const [x, y, z, index] = cells[i];
      const block = blockTable[index];
      if (typeof block === "string") {
        context.set(keyOf(x, y, z), block);
      }
    }
  }

  const cache = new Map<string, ParsedState | null>();
  const source: StateSource = {
    getSpec(x, y, z) {
      const key = keyOf(x, y, z);
      const op = opMap.get(key);
      if (op) {
        return op.block;
      }
      const found = context.get(key);
      return found === undefined ? null : found;
    },
    get(x, y, z) {
      const key = keyOf(x, y, z);
      if (cache.has(key)) {
        return cache.get(key) ?? null;
      }
      const spec = source.getSpec(x, y, z);
      const parsed = spec ? parseStateSpec(spec) : null;
      cache.set(key, parsed);
      return parsed;
    },
  };
  return { source, contextSize: context.size };
}

export function solveStates(ops: Op[], options: StateSolverOptions): AutoStateStats {
  const stats: AutoStateStats = {
    shapes: 0,
    connections: 0,
    blocksChanged: 0,
    boundarySensitive: 0,
    warnings: [],
  };
  if (options.autoState === false || ops.length === 0) {
    return stats;
  }

  const paletteById = new Map<string, PaletteEntry>();
  for (const entry of options.palette.blocks) {
    paletteById.set(entry.id, entry);
  }
  const { source, contextSize } = buildSources(ops, options.world);
  const bbox = options.bbox ?? null;

  let shapeChanges = 0;
  let connectionChanges = 0;

  for (const op of ops) {
    if (
      !op ||
      typeof op.block !== "string" ||
      typeof op.x !== "number" ||
      typeof op.y !== "number" ||
      typeof op.z !== "number"
    ) {
      // Malformed op: skip instead of crashing the whole solve (and losing all
      // the valid derived states already computed).
      continue;
    }
    const bracket = op.block.indexOf("[");
    const base = bracket >= 0 ? op.block.slice(0, bracket) : op.block;
    const entry = paletteById.get(base);
    if (!entry) {
      continue;
    }
    const stairBlock = isStairs(entry, base);
    const gateBlock = isFenceGate(entry, base);
    const wallBlock = isWall(entry, base);
    const fenceBlock = isFence(entry, base);
    const paneBlock = isPane(base);
    const barsBlock = isBars(base);
    const kind = wallBlock ? "wall" : fenceBlock ? "fence" : paneBlock ? "pane" : barsBlock ? "bars" : null;
    if (!stairBlock && !gateBlock && !kind) {
      continue;
    }
    if (
      bbox &&
      contextSize === 0 &&
      (stairBlock || fenceBlock || wallBlock || paneBlock || barsBlock || gateBlock) &&
      (op.x === bbox.minX ||
        op.x === bbox.maxX ||
        op.y === bbox.minY ||
        op.y === bbox.maxY ||
        op.z === bbox.minZ ||
        op.z === bbox.maxZ)
    ) {
      stats.boundarySensitive++;
    }
    const parsed = parseStateSpec(op.block);
    if (!parsed) {
      continue;
    }

    if (stairBlock && parsed.props.shape === undefined) {
      const facing = horizontalFacing(parsed.props.facing);
      const half = halfOf(parsed);
      const shape = stairShape(source, paletteById, op.x, op.y, op.z, facing, half);
      if (shape && schemaAllows(entry, "shape", shape)) {
        op.block = formatState(base, { ...parsed.props, shape });
        parsed.props.shape = shape;
        shapeChanges++;
      }
    }

    if (gateBlock && parsed.props.in_wall === undefined) {
      const facing = horizontalFacing(parsed.props.facing);
      const axis = axisOf(facing);
      const sides: Dir[] = axis === "x" ? ["north", "south"] : ["east", "west"];
      let inWall = false;
      for (const side of sides) {
        const [dx, dz] = DELTA[side];
        const neighbor = source.get(op.x + dx, op.y, op.z + dz);
        if (neighbor && isWall(paletteById.get(neighbor.base), neighbor.base)) {
          inWall = true;
          break;
        }
      }
      if (schemaAllows(entry, "in_wall", inWall ? "true" : "false")) {
        op.block = formatState(base, { ...parsed.props, in_wall: inWall ? "true" : "false" });
        parsed.props.in_wall = inWall ? "true" : "false";
        connectionChanges++;
      }
    }

    if (!kind) {
      continue;
    }

    let blockChanged = false;
    // Vanilla: a wall side is TALL when the block above *this* wall has collision
    // over that side's strip (a full block, another wall, a fence/pane above, ...).
    const aboveSelf = source.get(op.x, op.y + 1, op.z);
    const aboveSelfEntry = aboveSelf ? paletteById.get(aboveSelf.base) : undefined;
    const coveredAbove = !!(
      aboveSelf &&
      (isFullBlock(aboveSelfEntry, aboveSelf.base) ||
        isWall(aboveSelfEntry, aboveSelf.base) ||
        isFence(aboveSelfEntry, aboveSelf.base) ||
        isPane(aboveSelf.base) ||
        isBars(aboveSelf.base))
    );
    for (const dir of DIRS) {
      const [dx, dz] = DELTA[dir];
      const neighbor = source.get(op.x + dx, op.y, op.z + dz);
      const neighborEntry = neighbor ? paletteById.get(neighbor.base) : undefined;
      let connect = false;
      if (neighbor) {
        if (kind === "fence") {
          connect =
            isFence(neighborEntry, neighbor.base) ||
            (isFenceGate(neighborEntry, neighbor.base) &&
              axisOf(horizontalFacing(neighbor.props.facing)) !== axisOf(dir)) ||
            isFullBlock(neighborEntry, neighbor.base);
        } else if (kind === "wall") {
          connect =
            isWall(neighborEntry, neighbor.base) ||
            (isFenceGate(neighborEntry, neighbor.base) &&
              axisOf(horizontalFacing(neighbor.props.facing)) !== axisOf(dir)) ||
            isBars(neighbor.base) ||
            isFullBlock(neighborEntry, neighbor.base);
        } else {
          connect =
            isPane(neighbor.base) ||
            isBars(neighbor.base) ||
            neighbor.base === base ||
            isGlassBlock(neighbor.base) ||
            isFullBlock(neighborEntry, neighbor.base);
        }
      }

      if (parsed.props[dir] !== undefined) {
        continue;
      }
      if (kind === "wall") {
        if (!schemaAllows(entry, dir, connect ? "low" : "none")) {
          continue;
        }
        const value = !connect ? "none" : coveredAbove ? "tall" : "low";
        if (!schemaAllows(entry, dir, value)) {
          const fallback = connect ? "low" : "none";
          if (!schemaAllows(entry, dir, fallback)) {
            continue;
          }
          op.block = formatState(base, { ...parsed.props, [dir]: fallback });
          parsed.props = { ...parsed.props, [dir]: fallback };
          blockChanged = true;
          continue;
        }
        op.block = formatState(base, { ...parsed.props, [dir]: value });
        parsed.props = { ...parsed.props, [dir]: value };
        blockChanged = true;
      } else {
        const value = connect ? "true" : "false";
        if (!schemaAllows(entry, dir, value)) {
          continue;
        }
        op.block = formatState(base, { ...parsed.props, [dir]: value });
        parsed.props[dir] = value;
        blockChanged = true;
      }
    }

    if (kind === "wall" && parsed.props.up === undefined) {
      const above = source.get(op.x, op.y + 1, op.z);
      const wallAbove = !!(above && isWall(paletteById.get(above.base), above.base));
      // Vanilla rule: the centre post stays down only for a straight wall line
      // (exactly two opposite connections, none perpendicular) or a four-way
      // junction with nothing above; corners, T-shapes, ends and isolated walls
      // all rise.
      const connectsTo = (dir: Dir): boolean => {
        const explicit = parsed.props[dir];
        if (explicit !== undefined) {
          return explicit !== "none" && explicit !== "false";
        }
        const [dx, dz] = DELTA[dir];
        const neighbor = source.get(op.x + dx, op.y, op.z + dz);
        const neighborEntry = neighbor ? paletteById.get(neighbor.base) : undefined;
        return (
          !!neighbor &&
          (isWall(neighborEntry, neighbor.base) ||
            (isFenceGate(neighborEntry, neighbor.base) &&
              axisOf(horizontalFacing(neighbor.props.facing)) !== axisOf(dir)) ||
            isBars(neighbor.base) ||
            isFullBlock(neighborEntry, neighbor.base))
        );
      };
      const straightLine =
        (connectsTo("north") && connectsTo("south") && !connectsTo("east") && !connectsTo("west")) ||
        (connectsTo("east") && connectsTo("west") && !connectsTo("north") && !connectsTo("south"));
      const fourWay =
        connectsTo("north") && connectsTo("south") && connectsTo("east") && connectsTo("west");
      const up = wallAbove || !(straightLine || fourWay);
      if (schemaAllows(entry, "up", up ? "true" : "false")) {
        op.block = formatState(base, { ...parsed.props, up: up ? "true" : "false" });
        parsed.props.up = up ? "true" : "false";
        blockChanged = true;
      }
    }

    if (blockChanged) {
      connectionChanges++;
    }
  }

  stats.shapes = shapeChanges;
  stats.connections = connectionChanges;
  stats.blocksChanged = shapeChanges + connectionChanges;

  if (stats.boundarySensitive > 0) {
    stats.warnings.push(
      `${stats.boundarySensitive} shape/connection-sensitive block(s) sit on the job boundary; ` +
        "pass worldSample.blocks so existing neighbours can be considered.",
    );
  }

  return stats;
}

function stairShape(
  source: StateSource,
  palette: Map<string, PaletteEntry>,
  x: number,
  y: number,
  z: number,
  facing: Dir,
  half: string,
): string | null {
  const frontDir = facing;
  const front = source.get(
    x + DELTA[frontDir][0],
    y,
    z + DELTA[frontDir][1],
  );
  const frontEntry = front ? palette.get(front.base) : undefined;
  if (
    front &&
    isStairs(frontEntry, front.base) &&
    halfOf(front) === half
  ) {
    const neighborFacing = horizontalFacing(front.props.facing);
    if (axisOf(neighborFacing) !== axisOf(facing)) {
      const [ox, oz] = DELTA[OPPOSITE[neighborFacing]];
      if (canTakeShape(source, palette, x + ox, y, z + oz, facing, half)) {
        return neighborFacing === COUNTER_CLOCKWISE[facing] ? "outer_left" : "outer_right";
      }
    }
  }

  const backDir = OPPOSITE[facing];
  const back = source.get(
    x + DELTA[backDir][0],
    y,
    z + DELTA[backDir][1],
  );
  const backEntry = back ? palette.get(back.base) : undefined;
  if (
    back &&
    isStairs(backEntry, back.base) &&
    halfOf(back) === half
  ) {
    const neighborFacing = horizontalFacing(back.props.facing);
    if (axisOf(neighborFacing) !== axisOf(facing)) {
      const [ox, oz] = DELTA[neighborFacing];
      if (canTakeShape(source, palette, x + ox, y, z + oz, facing, half)) {
        return neighborFacing === COUNTER_CLOCKWISE[facing] ? "inner_left" : "inner_right";
      }
    }
  }
  return "straight";
}

function canTakeShape(
  source: StateSource,
  palette: Map<string, PaletteEntry>,
  x: number,
  y: number,
  z: number,
  facing: Dir,
  half: string,
): boolean {
  const neighbor = source.get(x, y, z);
  if (!neighbor) {
    return true;
  }
  const entry = palette.get(neighbor.base);
  if (!isStairs(entry, neighbor.base)) {
    return true;
  }
  return horizontalFacing(neighbor.props.facing) !== facing || halfOf(neighbor) !== half;
}
