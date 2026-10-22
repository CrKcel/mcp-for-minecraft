import type { Op } from "./types.js";

export interface PackedOps {
  blockTable: string[];
  ops: Array<[number, number, number, number]>;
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
