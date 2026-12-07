import { baseBlockId, isAirBlock } from "./blockSpec.js";
import type { Bounds, Op, OpSummary, PlayerOverlap } from "../../core/domain.js";
import type { PlayerState } from "../../core/protocol.js";

export function summarizeOps(
  ops: Op[],
  duplicateWrites: number,
  internalOverwrites = 0,
  top = 50,
): OpSummary {
  let air = 0;
  const counts = new Map<string, number>();
  for (const op of ops) {
    const id = baseBlockId(op.block);
    if (isAirBlock(op.block)) {
      air++;
    }
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const sorted = [...counts.entries()]
    .map(([block, count]) => ({ block, count }))
    .sort((a, b) => b.count - a.count || a.block.localeCompare(b.block))
    .slice(0, top);
  return {
    blocks: ops.length,
    nonAir: ops.length - air,
    air,
    counts: sorted,
    distinct: counts.size,
    duplicateWrites,
    internalOverwrites,
  };
}

function playerBox(player: PlayerState | null): Bounds | null {
  if (!player || player.x === undefined || player.y === undefined || player.z === undefined) {
    // Player position unknown (not in a world): overlap cannot be computed, and
    // assuming the origin would produce false positives near (0, 0, 0).
    return null;
  }
  const x = player.x;
  const y = player.y;
  const z = player.z;
  return {
    minX: x - 0.3,
    minY: y,
    minZ: z - 0.3,
    maxX: x + 0.3,
    maxY: y + 1.8,
    maxZ: z + 0.3,
  };
}

export function playerOverlap(bbox: Bounds | null, player: PlayerState, ops: Op[]): PlayerOverlap {
  if (!bbox) {
    return { intersects: false, opsInBox: 0, airOpsInBox: 0 };
  }
  const box = playerBox(player);
  if (!box) {
    return { intersects: false, opsInBox: 0, airOpsInBox: 0 };
  }
  const jobBox = {
    minX: bbox.minX,
    minY: bbox.minY,
    minZ: bbox.minZ,
    maxX: bbox.maxX + 1,
    maxY: bbox.maxY + 1,
    maxZ: bbox.maxZ + 1,
  };
  const intersects =
    box.minX < jobBox.maxX &&
    box.maxX > jobBox.minX &&
    box.minY < jobBox.maxY &&
    box.maxY > jobBox.minY &&
    box.minZ < jobBox.maxZ &&
    box.maxZ > jobBox.minZ;
  if (!intersects) {
    return { intersects: false, opsInBox: 0, airOpsInBox: 0 };
  }

  let opsInBox = 0;
  let airOpsInBox = 0;
  // Per-op test instead of the whole bbox: a player flying above a wide build
  // shares the bbox columns but no actual block, and used to trigger the
  // "overlaps the player" warning anyway.
  for (const op of ops) {
    const x1 = op.x;
    const y1 = op.y;
    const z1 = op.z;
    const x2 = x1 + 1;
    const y2 = y1 + 1;
    const z2 = z1 + 1;
    const hits =
      x1 < box.maxX &&
      x2 > box.minX &&
      y1 < box.maxY &&
      y2 > box.minY &&
      z1 < box.maxZ &&
      z2 > box.minZ;
    if (!hits) {
      continue;
    }
    opsInBox++;
    if (isAirBlock(op.block)) {
      airOpsInBox++;
    }
  }
  return { intersects: opsInBox > 0, opsInBox, airOpsInBox };
}

export function dryRunWarnings(
  summary: OpSummary,
  overlap: PlayerOverlap,
  options?: { ignorePlayerOverlap?: boolean },
): string[] {
  const warnings: string[] = [];
  if (!options?.ignorePlayerOverlap) {
    if (overlap.intersects) {
      warnings.push("The build region intersects the player's position.");
    }
    if (overlap.airOpsInBox > 0) {
      warnings.push(`${overlap.airOpsInBox} air/clear ops target the player's position.`);
    }
  }
  if (summary.air > 100_000) {
    warnings.push(`${summary.air} air/clear ops will be written; consider narrowing the clear region.`);
  }
  return warnings;
}
