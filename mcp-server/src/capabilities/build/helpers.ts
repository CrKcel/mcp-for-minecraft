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

export function filterPalette(palette: Palette, category?: string, tag?: string): PaletteEntry[] {
  const normalizedTag = tag && !tag.includes(":") ? `minecraft:${tag}` : tag;
  return palette.blocks.filter(
    (entry) => (!category || entry.category === category) && (!normalizedTag || entry.tags.includes(normalizedTag)),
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
