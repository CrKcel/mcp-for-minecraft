import type { DataOp, EntityOp, Op } from "./domain.js";

export interface PackedOps {
  blockTable: string[];
  ops: Array<[number, number, number, number]>;
}

export interface PackedChunk {
  blockTable: string[];
  ops: Array<[number, number, number, number]>;
  dataOps?: DataOp[];
  entityOps?: EntityOp[];
  removeEntities?: string[];
}

/** Packs positions + a per-chunk block dictionary to cut wire size. */
export function packOps(ops: Op[]): PackedOps {
  const blockTable: string[] = [];
  const indexByBlock = new Map<string, number>();
  const packed: Array<[number, number, number, number]> = [];
  for (const op of ops) {
    let index = indexByBlock.get(op.block);
    if (index === undefined) {
      index = blockTable.length;
      blockTable.push(op.block);
      indexByBlock.set(op.block, index);
    }
    packed.push([op.x, op.y, op.z, index]);
  }
  return { blockTable, ops: packed };
}

/**
 * Splits a job into wire frames. Decoration arrays ride on the final frame and
 * an empty block list still produces one frame so decor-only jobs are sent.
 */
export function packJobChunks(
  ops: Op[],
  dataOps: DataOp[],
  entityOps: EntityOp[],
  chunkSize = 4000,
  removeEntities?: string[],
): PackedChunk[] {
  const chunks: PackedChunk[] = [];
  const step = Math.max(1, Math.floor(chunkSize));
  if (ops.length === 0) {
    chunks.push({ blockTable: [], ops: [] });
  } else {
    for (let offset = 0; offset < ops.length; offset += step) {
      const packed = packOps(ops.slice(offset, offset + step));
      chunks.push({ blockTable: packed.blockTable, ops: packed.ops });
    }
  }
  const last = chunks[chunks.length - 1];
  if (dataOps.length > 0) {
    last.dataOps = dataOps;
  }
  if (entityOps.length > 0) {
    last.entityOps = entityOps;
  }
  if (removeEntities && removeEntities.length > 0) {
    last.removeEntities = removeEntities;
  }
  return chunks;
}
