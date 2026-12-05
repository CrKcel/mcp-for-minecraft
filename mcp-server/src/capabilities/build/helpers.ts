import type {
  Bounds,
  CompactBlockSample,
  DataOp,
  EntityOp,
  Op,
  Palette,
  PaletteEntry,
} from "../../core/domain.js";
import type { BlockQueryResult } from "../../core/protocol.js";

/** Shared helper functions for the world tool modules. */

export function fitMultiViewSize(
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

export function autoStateHint(stats: { shapes: number; connections: number } | undefined): string | null {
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

export function decorSummary(dataOps: DataOp[], entityOps: EntityOp[]) {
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

export interface PaletteFilter {
  category?: string;
  tag?: string;
  /** Exact block id, e.g. minecraft:oxidized_cut_copper. */
  id?: string;
  /** Id prefix, e.g. minecraft:waxed_oxidized (the whole copper family). */
  idPrefix?: string;
  /** Substring match, e.g. copper. */
  idContains?: string;
  /** JavaScript regular expression applied to the full id. */
  idRegex?: string;
}

function normalizeBlockId(value: string): string {
  return value.includes(":") ? value : `minecraft:${value}`;
}

export function filterPalette(palette: Palette, filter: PaletteFilter = {}): PaletteEntry[] {
  const normalizedTag = filter.tag && !filter.tag.includes(":") ? `minecraft:${filter.tag}` : filter.tag;
  const id = filter.id ? normalizeBlockId(filter.id) : undefined;
  const idPrefix = filter.idPrefix ? normalizeBlockId(filter.idPrefix) : undefined;
  // Substring matching is namespace-free: "copper" and "minecraft:copper" both
  // match minecraft:copper_block and minecraft:waxed_oxidized_copper_grate.
  const idContains = filter.idContains?.trim().replace(/^[^:]+:/, "") || undefined;
  let idRegex: RegExp | null = null;
  if (filter.idRegex) {
    try {
      idRegex = new RegExp(filter.idRegex);
    } catch (error) {
      throw new Error(`invalid idRegex: ${(error as Error).message}`);
    }
  }
  return palette.blocks.filter(
    (entry) =>
      (!filter.category || entry.category === filter.category) &&
      (!normalizedTag || entry.tags.includes(normalizedTag)) &&
      (!id || entry.id === id) &&
      (!idPrefix || entry.id.startsWith(idPrefix)) &&
      (!idContains || entry.id.includes(idContains)) &&
      (!idRegex || idRegex.test(entry.id)),
  );
}

export function categorySummary(palette: Palette): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>();
  for (const entry of palette.blocks) {
    counts.set(entry.category, (counts.get(entry.category) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);
}

export function boundsFromCorners(a: [number, number, number], b: [number, number, number]): Bounds {
  return {
    minX: Math.min(a[0], b[0]),
    minY: Math.min(a[1], b[1]),
    minZ: Math.min(a[2], b[2]),
    maxX: Math.max(a[0], b[0]),
    maxY: Math.max(a[1], b[1]),
    maxZ: Math.max(a[2], b[2]),
  };
}

export function expandBounds(bounds: Bounds, radius: number): Bounds {
  return {
    minX: bounds.minX - radius,
    minY: bounds.minY - radius,
    minZ: bounds.minZ - radius,
    maxX: bounds.maxX + radius,
    maxY: bounds.maxY + radius,
    maxZ: bounds.maxZ + radius,
  };
}

export function compactToSample(result: BlockQueryResult): CompactBlockSample | null {
  if (!result.blockTable || !result.cells) {
    return null;
  }
  return {
    from: result.from,
    to: result.to,
    blockTable: result.blockTable,
    cells: result.cells,
    ...(result.truncated !== undefined ? { truncated: result.truncated } : {}),
    ...(result.blockEntities ? { blockEntities: result.blockEntities } : {}),
  };
}

export function compactToOps(result: BlockQueryResult): Op[] {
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
