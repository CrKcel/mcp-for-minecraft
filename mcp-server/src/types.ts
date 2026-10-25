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

export interface UndoNext {
  jobId: string;
  dimension: string;
  bbox: Bounds;
  entries: number;
}

export interface PlayerState {
  inWorld: boolean;
  x?: number;
  y?: number;
  z?: number;
  eyeY?: number;
  yaw?: number;
  pitch?: number;
  dimension?: string;
  /** Current game mode name from the mod ("survival" | "creative" | "adventure" | "spectator"). */
  gameMode?: string;
  creative?: boolean;
  spectator?: boolean;
  opLevel?: number;
  reach?: number;
  singleplayer?: boolean;
  strategy?: string;
  paused?: boolean;
  windowActive?: boolean;
  serverPaused?: boolean;
  pauseSuppressed?: boolean;
  pauseOnLostFocus?: boolean;
  minY?: number;
  maxY?: number;
  fov?: number;
  aspect?: number;
  windowWidth?: number;
  windowHeight?: number;
  jobActive?: boolean;
  jobId?: string | null;
  jobDone?: number;
  jobTotal?: number;
  queuedJobs?: number;
  undoAvailable?: boolean;
  undoDepth?: number;
  undoNext?: UndoNext | null;
  /** True when the optional Litematica (投影) mod is installed in the game. */
  litematica?: boolean;
  supports?: {
    dataOps?: boolean;
    entityOps?: boolean;
    multiView?: boolean;
    terrainQuery?: boolean;
    litematicExport?: boolean;
    survival?: boolean;
    baritone?: boolean;
  };
}

/** One save-game entry from the mod's session op listSaves. */
export interface WorldSaveSummary {
  levelId: string;
  name: string;
  gameMode: string;
  hardcore: boolean;
  commands: boolean;
  version: string;
  lastPlayed: number;
  locked: boolean;
  disabled: boolean;
  conversionRequired: boolean;
  experimental: boolean;
  compatible: boolean;
}

/** Ack for a session op that started a world-entry flow (create/open/connect). */
export interface SessionActionResult {
  op: string;
  accepted: boolean;
  levelId?: string;
  name?: string;
  address?: string;
}

/** Result of the session op listSaves. */
export interface ListSavesResult extends SessionActionResult {
  saves: WorldSaveSummary[];
  count: number;
}

/** Result of exporting a build job as a Litematica .litematic projection file. */
export interface LitematicExportResult {
  jobId: string;
  name: string;
  /** Absolute path of the written .litematic file (on the machine running the game). */
  file: string;
  bytes: number;
  blocks: number;
  nonAir: number;
  air: number;
  tileEntities: number;
  entities: number;
  paletteSize: number;
  sizeX: number;
  sizeY: number;
  sizeZ: number;
  origin: [number, number, number];
  bbox: Bounds | null;
  litematica: boolean;
  projectionLoaded: boolean;
  projectionNote?: string;
  invalid?: number;
  invalidData?: number;
  invalidEntities?: number;
  warnings?: string[];
}

export interface RunCommandResult {
  command: string;
  source: "server" | "client";
  success: boolean | null;
  result: number | null;
  messages: string[];
  waitedTicks?: number;
  paused?: boolean;
  serverPaused?: boolean;
  windowActive?: boolean;
  note?: string;
  error?: string;
}

// ---------------------------------------------------------------------------
// Survival toolkit (protocol 9)
// ---------------------------------------------------------------------------

export interface SurvivalItem {
  item: string;
  count: number;
  damage?: number;
  maxDamage?: number;
  name: string;
}

export interface SurvivalState {
  health: number;
  maxHealth: number;
  food: number;
  saturation: number;
  air: number;
  maxAir: number;
  xpLevel: number;
  xpProgress: number;
  gameMode: string;
  armor: number;
  selectedSlot: number;
  held: SurvivalItem | null;
  velocity: { x: number; y: number; z: number };
  onGround: boolean;
  inWater: boolean;
  onFire: boolean;
  effects: Array<{ id: string; amplifier: number; duration: number; ambient: boolean }>;
  action: { op: string; ticksActive: number; detail?: string } | null;
  baritone: { available: boolean; pathing?: boolean };
}

export interface SurvivalEntity {
  uuid: string;
  type: string;
  name: string;
  x: number;
  y: number;
  z: number;
  distance: number;
  health: number;
  maxHealth: number;
  hostile: boolean;
}

export interface SurvivalInventory {
  selected: number;
  held: SurvivalItem | null;
  hotbar: Array<SurvivalItem | null>;
  main: Array<SurvivalItem | null>;
  armor: Record<string, SurvivalItem | null>;
  offhand: SurvivalItem | null;
  counts: Record<string, number>;
  openContainer: {
    containerId: number;
    slots: number;
    items: Array<SurvivalItem & { slot: number }>;
  } | null;
  note?: string;
}

/** Generic result for sustained/instant survival actions (walk, attack, dig, …). */
export interface SurvivalActionResult {
  op: string;
  status: string;
  ok: boolean;
  ticksActive?: number;
  [key: string]: unknown;
}

export interface SkipSample {
  reason: string;
  x: number;
  y: number;
  z: number;
  block?: string;
  detail?: string;
}

export interface JobSafety {
  playerOverlap: boolean;
  opsInPlayerBox: number;
  airOpsInPlayerBox: number;
  nearbyEntities: number;
  entityCount?: number;
  warnings: string[];
}

export interface JobResult {
  status: "done" | "running";
  jobId: string;
  strategy?: string;
  total?: number;
  placed?: number;
  skipped?: number;
  millis?: number;
  undoAvailable?: boolean;
  undoDepth?: number;
  undoBbox?: Bounds | null;
  origin?: [number, number, number] | null;
  bbox?: Bounds | null;
  skipReasons?: Record<string, number>;
  skippedSamples?: SkipSample[];
  unverified?: number;
  warnings?: string[];
  invalid?: number;
  invalidSamples?: string[];
  invalidData?: number;
  invalidDataSamples?: string[];
  invalidEntities?: number;
  invalidEntitySamples?: string[];
  requestedData?: number;
  dataApplied?: number;
  requestedEntities?: number;
  entitiesApplied?: number;
  decorSkipped?: number;
  safety?: JobSafety | null;
  pausedDuringJob?: boolean;
  windowActive?: boolean;
  serverPaused?: boolean;
  pauseSuppressed?: boolean;
  viewMayBeStale?: boolean;
  note?: string;
  done?: number;
}

export interface UndoResult {
  undoneJobId: string;
  restored: number;
  skipped: number;
  note?: string;
  bbox?: Bounds | null;
  depthRemaining: number;
  nextUndoBbox?: Bounds | null;
  partial: boolean;
  popped?: boolean;
  skipReasons?: Record<string, number>;
  skippedSamples?: SkipSample[];
  unverified?: number;
}

export interface JobHistoryEntry {
  jobId: string;
  kind: "build" | "undo" | "export";
  dimension: string;
  strategy: string | null;
  origin: [number, number, number] | null;
  bbox: Bounds | null;
  total: number;
  placed: number;
  skipped: number;
  skipReasons: Record<string, number>;
  skippedSamples: SkipSample[];
  unverified: number;
  millis: number;
  note: string | null;
  status: string;
  undoable: boolean;
  undoDepth: number;
  createdAt: number;
  paused: boolean;
  pausedDuringJob: boolean;
  windowActive: boolean;
  serverPaused: boolean;
  pauseSuppressed: boolean;
  warnings: string[];
}

export interface JobHistoryResult {
  entries: JobHistoryEntry[];
}

export interface ScreenshotCamera {
  chunkLoaded: boolean;
  inSolid: boolean;
  inFluid: boolean;
  block?: string;
}

export interface ScreenshotResult {
  pngBase64: string;
  originalWidth: number;
  originalHeight: number;
  width: number;
  height: number;
  scale: number;
  fov: number;
  maxWidth: number;
  wasPaused: boolean;
  windowActive: boolean;
  serverPaused: boolean;
  pauseSuppressed: boolean;
  settleTicks: number;
  framesRendered?: number;
  allSectionsRendered?: boolean;
  repaused: boolean;
  stalePossible: boolean;
  camera: ScreenshotCamera;
  cameraWarnings: string[];
  warning?: string | null;
}

export interface ScreenshotOptions {
  pos?: [number, number, number];
  yaw?: number;
  pitch?: number;
  settleTicks?: number;
  width?: number;
  height?: number;
  maxWidth?: number;
  fov?: number;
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

export interface BlockHit {
  x: number;
  y: number;
  z: number;
  block: string;
  nbt?: string;
}

export interface WorldQueryBase {
  dimension: string;
  source: "server" | "client";
  authoritative: boolean;
  paused: boolean;
  windowActive: boolean;
  serverPaused: boolean;
  jobActive: boolean;
  jobId: string | null;
  jobDone: number;
  jobTotal: number;
  minY: number;
  maxY: number;
  loadedChunks: number;
  unloadedChunks: number;
  unloaded: Array<{ x: number; z: number }>;
  warning?: string | null;
}

export interface BlockQueryResult extends WorldQueryBase {
  kind: "blocks";
  from: [number, number, number];
  to: [number, number, number];
  clampedY: boolean;
  scanned: number;
  matched: number;
  returned: number;
  truncated: boolean;
  blocks: BlockHit[];
  counts: Array<{ block: string; count: number }>;
  states?: Array<{ block: string; count: number }>;
  distinct: number;
  includeData?: boolean;
  dataIncluded?: number;
  dataTruncated?: boolean;
  compact?: boolean;
  blockTable?: string[];
  cells?: Array<[number, number, number, number]>;
}

export interface EntityHit {
  type: string;
  uuid: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  nbt?: string;
}

export interface EntityQueryResult extends WorldQueryBase {
  kind: "entities";
  from: [number, number, number];
  to: [number, number, number];
  clampedY: boolean;
  limit: number;
  matched: number;
  returned: number;
  truncated: boolean;
  includeNbt: boolean;
  entityType: string | null;
  entities: EntityHit[];
  counts: Array<{ type: string; count: number }>;
}

export interface TerrainQueryResult extends WorldQueryBase, TerrainSample {
  kind: "terrain";
  sampledTo: [number, number];
  requestedColumns: number;
  samples: number;
  maxSamples: number;
  maxScanDepth: number;
  includeBiome: boolean;
  loadedSamples: number;
  unloadedSamples: number;
  emptyColumns: number;
  noGroundColumns: number;
  scanned: number;
}

export interface HeightmapQueryResult extends WorldQueryBase {
  kind: "heightmap";
  heightmap: string;
  from: [number, number];
  to: [number, number];
  width: number;
  depth: number;
  minTopY: number | null;
  maxTopY: number | null;
  ys: Array<number | null>;
  blocks?: Array<string | null>;
}

export type WorldQueryResult =
  | BlockQueryResult
  | HeightmapQueryResult
  | EntityQueryResult
  | TerrainQueryResult;
