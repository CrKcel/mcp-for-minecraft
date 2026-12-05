import { baseBlockId } from "../../build/blockSpec.js";

export interface CuboidPrimitive {
  block: string;
  from: [number, number, number];
  to: [number, number, number];
  volume: number;
}

export interface CuboidMergeOptions {
  from: [number, number, number];
  to: [number, number, number];
  blockTable: string[];
  cells: Array<[number, number, number, number]>;
  simplifyState?: boolean;
  maxPrimitives?: number;
}

export interface CuboidMergeResult {
  primitives: CuboidPrimitive[];
  totalPrimitives: number;
  totalBlocks: number;
  distinctBlocks: number;
  truncatedPrimitives: boolean;
}

/** Strip redundant "minecraft:" namespace to save LLM tokens while keeping mod namespaces intact. */
export function shortBlockName(block: string): string {
  return block.startsWith("minecraft:") ? block.slice("minecraft:".length) : block;
}

/** Normalize a block state string according to simplifyState. */
export function normalizeBlockKey(block: string, simplifyState: boolean): string {
  const normalized = simplifyState ? baseBlockId(block) : block;
  return shortBlockName(normalized);
}

/**
 * Lossless 3D greedy cuboid decomposition (X -> Z -> Y expansion) of sparse voxel cells.
 * Reconstructs every input cell exactly once with no overlaps.
 */
export function mergeCuboids(options: CuboidMergeOptions): CuboidMergeResult {
  const { from, to, blockTable, cells } = options;
  const simplifyState = options.simplifyState ?? false;
  const maxPrimitives = options.maxPrimitives ?? 250;

  const minX = Math.min(from[0], to[0]);
  const maxX = Math.max(from[0], to[0]);
  const minY = Math.min(from[1], to[1]);
  const maxY = Math.max(from[1], to[1]);
  const minZ = Math.min(from[2], to[2]);
  const maxZ = Math.max(from[2], to[2]);

  const sx = maxX - minX + 1;
  const sy = maxY - minY + 1;
  const sz = maxZ - minZ + 1;

  if (cells.length === 0) {
    return {
      primitives: [],
      totalPrimitives: 0,
      totalBlocks: 0,
      distinctBlocks: 0,
      truncatedPrimitives: false,
    };
  }

  // Remap blockTable indices through normalization so equivalent blocks merge together.
  const keyToId = new Map<string, number>();
  const idToKey: string[] = [];
  const tableRemap = new Int32Array(blockTable.length);
  for (let i = 0; i < blockTable.length; i++) {
    const key = normalizeBlockKey(blockTable[i], simplifyState);
    let mapped = keyToId.get(key);
    if (mapped === undefined) {
      mapped = idToKey.length;
      idToKey.push(key);
      keyToId.set(key, mapped);
    }
    tableRemap[i] = mapped;
  }

  const totalVolume = sx * sy * sz;
  // Dense Int32Array is fast and compact up to 2M voxels (worldQuery MAX_VOLUME is 1M).
  const grid = new Int32Array(totalVolume);
  grid.fill(-1);
  const yStride = sx * sz;
  const usedKeys = new Set<number>();
  let totalBlocks = 0;

  for (let i = 0; i < cells.length; i++) {
    const [x, y, z, rawIdx] = cells[i];
    if (x < minX || x > maxX || y < minY || y > maxY || z < minZ || z > maxZ) {
      continue;
    }
    if (rawIdx < 0 || rawIdx >= tableRemap.length) {
      continue;
    }
    const mapped = tableRemap[rawIdx];
    const flat = (y - minY) * yStride + (z - minZ) * sx + (x - minX);
    if (grid[flat] === -1) {
      totalBlocks++;
    }
    grid[flat] = mapped;
    usedKeys.add(mapped);
  }

  const allPrimitives: CuboidPrimitive[] = [];

  for (let ly = 0; ly < sy; ly++) {
    const yBase = ly * yStride;
    for (let lz = 0; lz < sz; lz++) {
      const zBase = yBase + lz * sx;
      for (let lx = 0; lx < sx; lx++) {
        const startFlat = zBase + lx;
        const blockId = grid[startFlat];
        if (blockId < 0) {
          continue;
        }

        // 1. Expand along +X
        let ex = lx + 1;
        while (ex < sx && grid[zBase + ex] === blockId) {
          ex++;
        }

        // 2. Expand along +Z while the entire [lx, ex) span matches
        let ez = lz + 1;
        zLoop: while (ez < sz) {
          const rowBase = yBase + ez * sx;
          for (let x = lx; x < ex; x++) {
            if (grid[rowBase + x] !== blockId) {
              break zLoop;
            }
          }
          ez++;
        }

        // 3. Expand along +Y while the entire [lx, ex) x [lz, ez) plane matches
        let ey = ly + 1;
        yLoop: while (ey < sy) {
          const planeBase = ey * yStride;
          for (let z = lz; z < ez; z++) {
            const rowBase = planeBase + z * sx;
            for (let x = lx; x < ex; x++) {
              if (grid[rowBase + x] !== blockId) {
                break yLoop;
              }
            }
          }
          ey++;
        }

        // Mark merged cuboid as visited (-1)
        for (let y = ly; y < ey; y++) {
          const planeBase = y * yStride;
          for (let z = lz; z < ez; z++) {
            const rowBase = planeBase + z * sx;
            for (let x = lx; x < ex; x++) {
              grid[rowBase + x] = -1;
            }
          }
        }

        const w = ex - lx;
        const h = ey - ly;
        const d = ez - lz;
        allPrimitives.push({
          block: idToKey[blockId],
          from: [minX + lx, minY + ly, minZ + lz],
          to: [minX + ex - 1, minY + ey - 1, minZ + ez - 1],
          volume: w * h * d,
        });
      }
    }
  }

  // Sort by largest volume first (preserving structural clarity if truncated)
  allPrimitives.sort((a, b) => {
    if (b.volume !== a.volume) {
      return b.volume - a.volume;
    }
    if (a.block !== b.block) {
      return a.block.localeCompare(b.block);
    }
    return a.from[1] - b.from[1] || a.from[0] - b.from[0] || a.from[2] - b.from[2];
  });

  const truncatedPrimitives = allPrimitives.length > maxPrimitives;
  const primitives = truncatedPrimitives ? allPrimitives.slice(0, maxPrimitives) : allPrimitives;

  return {
    primitives,
    totalPrimitives: allPrimitives.length,
    totalBlocks,
    distinctBlocks: usedKeys.size,
    truncatedPrimitives,
  };
}

/** Format merged cuboids into a compact, DSL-like text layout grouped by block type. */
export function formatCuboidView(
  from: [number, number, number],
  to: [number, number, number],
  merged: CuboidMergeResult,
): string {
  const header =
    `# Cuboids [${from[0]},${from[1]},${from[2]}]..[${to[0]},${to[1]},${to[2]}] | ` +
    `${merged.totalBlocks} blocks (${merged.distinctBlocks} types) -> ${merged.totalPrimitives} primitives` +
    (merged.truncatedPrimitives ? ` (showing top ${merged.primitives.length} by volume)` : "");

  if (merged.primitives.length === 0) {
    return `${header}\n(empty)`;
  }

  // Group primitives by block name, ordered by total volume per block descending
  const groups = new Map<string, { totalVolume: number; boxes: CuboidPrimitive[]; singles: CuboidPrimitive[] }>();
  for (const prim of merged.primitives) {
    let group = groups.get(prim.block);
    if (!group) {
      group = { totalVolume: 0, boxes: [], singles: [] };
      groups.set(prim.block, group);
    }
    group.totalVolume += prim.volume;
    if (prim.volume === 1) {
      group.singles.push(prim);
    } else {
      group.boxes.push(prim);
    }
  }

  const ordered = [...groups.entries()].sort(
    (a, b) => b[1].totalVolume - a[1].totalVolume || a[0].localeCompare(b[0]),
  );

  const lines: string[] = [header];
  for (const [block, group] of ordered) {
    lines.push(`${block} (${group.totalVolume}):`);
    for (const box of group.boxes) {
      const w = box.to[0] - box.from[0] + 1;
      const h = box.to[1] - box.from[1] + 1;
      const d = box.to[2] - box.from[2] + 1;
      lines.push(
        `  box [${box.from[0]},${box.from[1]},${box.from[2]}]..[${box.to[0]},${box.to[1]},${box.to[2]}] (${w}x${h}x${d})`,
      );
    }
    if (group.singles.length > 0) {
      // Pack single-block points up to 6 per line for high token efficiency
      const coords = group.singles.map((s) => `[${s.from[0]},${s.from[1]},${s.from[2]}]`);
      for (let i = 0; i < coords.length; i += 6) {
        lines.push(`  at ${coords.slice(i, i + 6).join(", ")}`);
      }
    }
  }

  return lines.join("\n");
}
