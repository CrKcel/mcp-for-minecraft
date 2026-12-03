import type { PaletteEntry } from "../../core/domain.js";

/**
 * Shared block-spec parsing and block-kind heuristics. One canonical copy of the
 * `ns:path[k=v]` parsing used by diagnostics, the state solver and the preview
 * renderers. (The sandbox DSL keeps its own in-guest copy; a parity test in
 * test/blockSpec.test.ts keeps the two aligned.)
 */

export function baseBlockId(spec: string): string {
  const bracket = spec.indexOf("[");
  return bracket >= 0 ? spec.slice(0, bracket) : spec;
}

export function isAirBlock(spec: string): boolean {
  const id = baseBlockId(spec);
  return id === "minecraft:air" || id === "minecraft:cave_air" || id === "minecraft:void_air";
}

export interface ParsedState {
  base: string;
  props: Record<string, string>;
}

/** Parses `ns:path[k=v,k2=v2]`; returns null for malformed state parts. */
export function parseStateSpec(spec: string): ParsedState | null {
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

/** Serializes back to canonical form with sorted property keys. */
export function formatState(base: string, props: Record<string, string>): string {
  const keys = Object.keys(props).sort();
  if (keys.length === 0) {
    return base;
  }
  return `${base}[${keys.map((key) => `${key}=${props[key]}`).join(",")}]`;
}

const NON_FULL_PATTERN =
  /(_stairs|_slab|_fence|_fence_gate|_wall|_pane|_bars|_door|_trapdoor|_carpet|_button|_pressure_plate|_sign|_banner|_torch|_lantern|_chain|_ladder|_pot|_rail|_sapling|_flower|_coral_fan|_candle)$/;

export function isStairs(entry: PaletteEntry | undefined, base: string): boolean {
  return base.endsWith("_stairs") || entry?.tags.includes("minecraft:stairs") === true;
}

export function isFence(entry: PaletteEntry | undefined, base: string): boolean {
  if (base.endsWith("_fence_gate")) {
    return false;
  }
  return base.endsWith("_fence") || entry?.tags.includes("minecraft:fences") === true;
}

export function isFenceGate(entry: PaletteEntry | undefined, base: string): boolean {
  return base.endsWith("_fence_gate") || entry?.tags.includes("minecraft:fence_gates") === true;
}

export function isWall(entry: PaletteEntry | undefined, base: string): boolean {
  return base.endsWith("_wall") || entry?.tags.includes("minecraft:walls") === true;
}

export function isPane(base: string): boolean {
  return base.endsWith("_pane") || base === "minecraft:glass_pane";
}

export function isBars(base: string): boolean {
  return base.endsWith("_bars");
}

export function isGlassBlock(base: string): boolean {
  return base === "minecraft:glass" || (base.endsWith("_glass") && !isPane(base));
}

// In modern vanilla, FenceBlock connects to any fence regardless of material
// (nether brick fences connect to oak fences and so on), so no wooden/non-wooden
// distinction is needed.
export function schemaAllows(entry: PaletteEntry | undefined, prop: string, value: string): boolean {
  const values = entry?.props?.[prop];
  return !values || values.includes(value);
}

export function isFullBlock(entry: PaletteEntry | undefined, base: string): boolean {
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
