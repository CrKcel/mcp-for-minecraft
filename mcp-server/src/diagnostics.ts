import type { Bounds, Op, OpSummary, PlayerOverlap, PlayerState, ReachEstimate } from "./types.js";

export function baseBlockId(spec: string): string {
  const bracket = spec.indexOf("[");
  return bracket >= 0 ? spec.slice(0, bracket) : spec;
}

export function isAirBlock(spec: string): boolean {
  const id = baseBlockId(spec);
  return id === "minecraft:air" || id === "minecraft:cave_air" || id === "minecraft:void_air";
}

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

function playerBox(player: PlayerState): Bounds {
  const x = player.x ?? 0;
  const y = player.y ?? 0;
  const z = player.z ?? 0;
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
  return { intersects, opsInBox, airOpsInBox };
}

export function reachEstimate(ops: Op[], player: PlayerState): ReachEstimate {
  const reach = player.reach ?? 4.5;
  const ex = player.x ?? 0;
  const ey = player.eyeY ?? (player.y ?? 0) + 1.62;
  const ez = player.z ?? 0;
  let within = 0;
  let outside = 0;
  let maxDistance = 0;
  for (const op of ops) {
    const dx = op.x + 0.5 - ex;
    const dy = op.y + 0.5 - ey;
    const dz = op.z + 0.5 - ez;
    const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (distance <= reach) {
      within++;
    } else {
      outside++;
    }
    maxDistance = Math.max(maxDistance, distance);
  }
  return { reach, within, outside, maxDistance: Number(maxDistance.toFixed(2)) };
}

export function dryRunWarnings(
  summary: OpSummary,
  overlap: PlayerOverlap,
  reach: ReachEstimate,
  strategy: string | undefined,
): string[] {
  const warnings: string[] = [];
  if (overlap.intersects) {
    warnings.push("The build region intersects the player's position.");
  }
  if (overlap.airOpsInBox > 0) {
    warnings.push(`${overlap.airOpsInBox} air/clear ops target the player's position.`);
  }
  if (summary.air > 100_000) {
    warnings.push(`${summary.air} air/clear ops will be written; consider narrowing the clear region.`);
  }
  if (strategy === "emulated" && reach.outside > 0) {
    warnings.push(
      `${reach.outside} blocks are outside the player's emulated reach of ${reach.reach}; they will be skipped.`,
    );
  }
  return warnings;
}
