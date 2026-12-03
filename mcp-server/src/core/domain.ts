/**
 * Shared domain model: geometry, block ops, palette and world-sample data used
 * across the sandbox host, tool layer and renderers. Pure data — no wire-format
 * coupling. The mod wire contract lives in protocol.ts.
 */

export interface Op {
  x: number;
  y: number;
  z: number;
  block: string;
}

export type Facing = "north" | "east" | "south" | "west" | "up" | "down";

/** Block entity data applied after the block itself is placed. */
export interface DataOp {
  x: number;
  y: number;
  z: number;
  nbt: string;
}

/** Decoration entity anchored to a block position; the mod injects id/Pos/Rotation. */
export interface EntityOp {
  type: string;
  x: number;
  y: number;
  z: number;
  facing?: Facing;
  yaw?: number;
  pitch?: number;
  nbt: string;
}

export interface JobPayload {
  ops: Op[];
  dataOps: DataOp[];
  entityOps: EntityOp[];
}

export interface Bounds {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

export interface PaletteEntry {
  id: string;
  hex: string;
  category: string;
  tags: string[];
  props?: Record<string, string[]>;
  /** True when the default state has a full collision cube; used for connection inference. */
  full?: boolean;
}

export interface HeightmapSample {
  from: [number, number];
  to: [number, number];
  width: number;
  depth: number;
  ys: Array<number | null>;
  blocks?: Array<string | null>;
}

/** Compact block dump: positions plus a shared state table. */
export interface CompactBlockSample {
  from: [number, number, number];
  to: [number, number, number];
  blockTable: string[];
  cells: Array<[number, number, number, number]>;
}

export interface TerrainSample {
  from: [number, number];
  to: [number, number];
  step: number;
  width: number;
  depth: number;
  sampledTo?: [number, number];
  groundY: Array<number | null>;
  topY: Array<number | null>;
  waterDepth: Array<number | null>;
  surface: Array<number | null>;
  blockTable: string[];
  biomeIdx?: Array<number | null>;
  biomeTable?: string[];
  worldMinY?: number;
  worldMaxY?: number;
  coverage?: {
    loadedSamples: number;
    unloadedSamples: number;
    emptyColumns: number;
    noGroundColumns: number;
  };
}

export interface WorldSample {
  heightmap?: HeightmapSample;
  blocks?: CompactBlockSample;
  terrain?: TerrainSample;
}

export interface Palette {
  mc: string;
  hash: string;
  propsVersion?: number;
  blocks: PaletteEntry[];
  allBlocks: string[];
}

export interface OpSummary {
  blocks: number;
  nonAir: number;
  air: number;
  counts: Array<{ block: string; count: number }>;
  distinct: number;
  duplicateWrites: number;
  internalOverwrites: number;
}

export interface PlayerOverlap {
  intersects: boolean;
  opsInBox: number;
  airOpsInBox: number;
}
