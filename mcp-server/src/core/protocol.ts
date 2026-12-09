/**
 * Mod wire contract: message payloads exchanged with the Minecraft mod over the
 * WebSocket bridge (player/session/survival state, job results, screenshots,
 * world query results) plus tool-layer result aggregates built on top of them.
 * Changing anything here may require a protocol bump on the Java side.
 */

import type { Bounds, TerrainSample } from "./domain.js";

export interface SkipSample {
  reason: string;
  x: number;
  y: number;
  z: number;
  block?: string;
  detail?: string;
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
  /** Effective chunk render/view distance in chunks; camera framing stays inside it. */
  renderDistance?: number;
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
  /** First-person spatial anchor fields (protocol 15). */
  standingOn?: string | null;
  headroom?: number;
  canSeeSky?: boolean;
  light?: { sky: number; block: number };
  lookingAt?:
    | { kind: "block"; pos: [number, number, number]; face: string; block: string; dist: number }
    | { kind: "entity"; type: string; uuid: string; name: string; pos: [number, number, number]; dist: number }
    | null;
  supports?: {
    dataOps?: boolean;
    entityOps?: boolean;
    entityRemove?: boolean;
    multiView?: boolean;
    terrainQuery?: boolean;
    spaceQuery?: boolean;
    litematicExport?: boolean;
    survival?: boolean;
    baritone?: boolean;
  };
}

/**
 * Push payload the mod sends right after the handshake and whenever world
 * membership or the game mode changes; it drives automatic tool disclosure.
 */
export interface PlayerStateChanged {
  inWorld: boolean;
  gameMode?: string;
  creative?: boolean;
  spectator?: boolean;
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
  note?: string;
  error?: string;
}

// ---------------------------------------------------------------------------
// Survival toolkit (protocol 9, extended through 12)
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
  /** Open container/workstation screen, or null when none is open. */
  openMenu: SurvivalOpenMenu | null;
}

/** The single menu a survival tool may be driving. */
export interface SurvivalOpenMenu {
  kind: string;
  title: string;
  containerId: number;
  slots: number;
  openedByTool: boolean;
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
    kind?: string;
    roles?: Record<string, number | string>;
    progress?: ContainerProgress | null;
    items: Array<SurvivalItem & { slot: number }>;
  } | null;
  note?: string;
}

/** Furnace burn/cook progress as 0-1 floats. */
export interface ContainerProgress {
  lit: boolean;
  burn: number;
  cook: number;
}

/** Slot roles for known containers (ingredient/fuel/result, input/additional, …). */
export type ContainerRoles = Record<string, number | string>;

/** Unified open-menu report shared by manage_container and manage_inventory. */
export interface ContainerReport {
  kind: string;
  title: string;
  containerId: number;
  size: number;
  playerSlots: number;
  emptySlots: number;
  openedByTool: boolean;
  roles: ContainerRoles;
  items: Array<SurvivalItem & { slot: number; section: string; index: number }>;
}

/** manage_container open/read/close result. */
export interface ContainerResult extends SurvivalActionResult {
  status: string;
  container?: ContainerReport;
  progress?: ContainerProgress;
  closed?: boolean;
  hint?: string;
}

/** One selectable ingredient, optionally a tag with resolved item examples. */
export interface RecipeIngredientOption {
  item: string;
  tag: string | null;
}

export interface RecipeIngredient {
  count: number;
  options: RecipeIngredientOption[];
  truncatedOptions?: boolean;
}

/** One recipe row from query_recipe. */
export interface RecipeSummary {
  displayId: number;
  id: string | null;
  type: string;
  station: string;
  width?: number;
  height?: number;
  ingredients: RecipeIngredient[];
  output: { item: string; count: number; name: string };
  outputs: Array<{ item: string; count: number; name: string }>;
  craftable: boolean;
  unlocked: boolean;
  duration: number | null;
  experience: number | null;
}

export interface RecipeQueryResult {
  source: "server" | "recipe_book";
  count: number;
  total: number;
  truncated: boolean;
  note: string | null;
  recipes: RecipeSummary[];
}

/** craft_item result (done / partial / missing_materials / dry_run / …). */
export interface CraftResult extends SurvivalActionResult {
  status: string;
  recipe?: {
    displayId: number;
    id: string | null;
    output: { item: string; count: number };
    station: string;
  };
  requested?: number;
  crafted?: number;
  batches?: number;
  outputPerBatch?: number;
  consumed?: Array<{ item: string; count: number }>;
  missing?: Array<{ count: number; options?: string[] }>;
  stationUsed?: string;
  openedStation?: boolean;
  closedStation?: boolean;
  leftovers?: Array<{ slot: number; item: string; count: number }>;
  alternatives?: Array<{ displayId: number; output: { item: string; count: number } }>;
  hint?: string | null;
}

/** transfer_items result. */
export interface TransferResult extends SurvivalActionResult {
  status: string;
  requested?: number;
  moved?: Array<{ item: string; count: number; from: number[]; to: number[] }>;
  skipped?: Array<{ slot: number; reason: string }>;
  remaining?: number;
  cursorEmpty?: boolean;
  plan?: Record<string, unknown>;
  hint?: string;
}

/** Anvil / enchanting table / grindstone result. */
export interface WorkstationResult extends SurvivalActionResult {
  status: string;
  levelCost?: number;
  playerLevels?: number;
  result?: SurvivalItem | null;
  taken?: boolean;
  slots?: ContainerRoles;
  openedByTool?: boolean;
  offers?: Array<{
    option: number;
    levelCost: number;
    lapisCost: number;
    clue: string | null;
    available: boolean;
  }>;
  lapisAvailable?: number;
  enchanted?: Array<{ id: string; level: number }>;
  hint?: string;
}

/** One merchant offer. */
export interface MerchantOffer {
  index: number;
  costA: { item: string; count: number } | null;
  costB: { item: string; count: number } | null;
  result: { item: string; count: number } | null;
  uses: number;
  maxUses: number;
  xp: number;
  outOfStock: boolean;
  demand: number;
  specialPriceDiff: number;
}

/** trade_villager result (offers / done / missing_payment / out_of_stock / …). */
export interface TradeResult extends SurvivalActionResult {
  status: string;
  merchant?: { name: string; profession?: string; level?: number; uuid?: string };
  offers?: MerchantOffer[];
  trades?: number;
  consumed?: Array<{ item: string; count: number }>;
  received?: Array<{ item: string; count: number }>;
  outOfStock?: boolean;
  remainingUses?: number;
  openedByTool?: boolean;
  availableTrades?: number;
  hint?: string;
}

/** manage_equipment state payload. */
export interface EquipmentStateResult extends SurvivalActionResult {
  status: "state";
  state: {
    armor: Record<string, SurvivalItem | null>;
    offhand: SurvivalItem | null;
    held: SurvivalItem | null;
    selectedSlot: number;
    armorPoints: number;
  };
}

/** manage_equipment equip/unequip/best result. */
export interface EquipmentResult extends SurvivalActionResult {
  status: string;
  state?: EquipmentStateResult["state"];
  changes?: Array<{
    slot: string;
    before: SurvivalItem | null;
    after: SurvivalItem | null;
  }>;
  selectedSlot?: number;
  candidates?: Array<{ slot: number; item: string; name: string; forSlot?: string; score: number }>;
  hint?: string | null;
}

/** Generic result for sustained/instant survival actions (walk, attack, dig, …). */
export interface SurvivalActionResult {
  op: string;
  status: string;
  ok: boolean;
  ticksActive?: number;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------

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
  entitiesRemoved?: number;
  spawnedEntities?: string[];
  decorSkipped?: number;
  safety?: JobSafety | null;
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
  warnings: string[];
}

export interface JobHistoryResult {
  entries: JobHistoryEntry[];
}

// ---------------------------------------------------------------------------
// Screenshots
// ---------------------------------------------------------------------------

export interface ScreenshotCamera {
  chunkLoaded: boolean;
  inSolid: boolean;
  inFluid: boolean;
  block?: string;
}

export type ScreenshotSource = "offscreen" | "player";

export interface ScreenshotResult {
  source?: ScreenshotSource;
  pngBase64: string;
  originalWidth: number;
  originalHeight: number;
  width: number;
  height: number;
  scale: number;
  fov: number;
  maxWidth: number;
  settleTicks: number;
  framesRendered?: number;
  allSectionsRendered?: boolean;
  camera: ScreenshotCamera;
  cameraWarnings: string[];
  warning?: string | null;
}

export interface ScreenshotOptions {
  /** "offscreen" (detached freecam; creative/spectator only) or "player" (live player viewport). */
  source?: ScreenshotSource;
  pos?: [number, number, number];
  /** Target point; the mod derives yaw/pitch from pos (or the player's eye). Takes precedence over yaw/pitch. */
  lookAt?: [number, number, number];
  yaw?: number;
  pitch?: number;
  settleTicks?: number;
  width?: number;
  height?: number;
  maxWidth?: number;
  fov?: number;
}

// ---------------------------------------------------------------------------
// World queries
// ---------------------------------------------------------------------------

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
  blockEntities?: Array<[number, number, number, string]>;
  blockEntitiesTruncated?: boolean;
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
  includeLayers?: boolean;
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

export interface SpaceRadarSector {
  dir: string;
  wallDist?: number;
  wallBlock?: string;
  dropDist?: number;
  dropDepth?: number;
  hazard?: string;
  hazardDist?: number;
  opening?: string;
  openingDist?: number;
}

export interface SpaceRadarPoiGroup {
  count: number;
  nearest: Array<{ block: string; pos: [number, number, number]; dist: number }>;
}

export interface SpaceRadarQueryResult extends WorldQueryBase {
  kind: "space";
  mode: "radar";
  center: [number, number, number];
  radius: number;
  sectors: SpaceRadarSector[];
  pois: Record<string, SpaceRadarPoiGroup>;
}

export interface SpaceCavityNode {
  id: string;
  from: [number, number, number];
  to: [number, number, number];
  cells: number;
  outdoor: boolean;
  avgClearance: number;
  avgLight: number;
  floor?: string;
  portals?: string[];
  pois?: string[];
}

export interface SpaceCavityLink {
  from: string;
  to: string;
  via: string;
  pos: [number, number, number];
}

export interface SpaceCavitiesQueryResult extends WorldQueryBase {
  kind: "space";
  mode: "cavities";
  from: [number, number, number];
  to: [number, number, number];
  totalSpaces: number;
  truncated: boolean;
  playerInSpace: string | null;
  spaces: SpaceCavityNode[];
  links: SpaceCavityLink[];
}

export type WorldQueryResult =
  | BlockQueryResult
  | HeightmapQueryResult
  | EntityQueryResult
  | TerrainQueryResult
  | SpaceRadarQueryResult
  | SpaceCavitiesQueryResult;

// ---------------------------------------------------------------------------
// Game events and chat (protocol 11)
// ---------------------------------------------------------------------------

export const EVENT_KINDS = [
  "chat",
  "system",
  "health",
  "hurt",
  "death",
  "entity_near",
  "player_join",
  "player_leave",
  "block_change",
  "world_join",
  "world_leave",
] as const;

export type EventKind = (typeof EVENT_KINDS)[number];

/** Event kinds collected by default; entity_near/block_change need an explicit subscription. */
export const DEFAULT_EVENT_KINDS: readonly EventKind[] = [
  "chat",
  "system",
  "health",
  "hurt",
  "death",
  "player_join",
  "player_leave",
  "world_join",
  "world_leave",
];

export interface EventSender {
  name: string;
  uuid: string;
}

export interface ChatEventData {
  text: string;
  content: string;
  sender: EventSender | null;
  signed: boolean;
  sourceTs: number | null;
}

export interface SystemEventData {
  text: string;
  overlay: boolean;
  visible: boolean;
}

export interface HealthEventData {
  health: number;
  maxHealth: number;
  absorption: number;
  previousHealth: number;
  previousAbsorption: number;
  snapshot: boolean;
}

export interface HurtEventData {
  health: number;
  maxHealth: number;
  absorption: number;
  amount: number;
  hurtTime: number;
}

export interface DeathEventData {
  health: number;
  maxHealth: number;
  pos: [number, number, number];
}

export interface EntityNearEventData {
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
  transition: "enter" | "snapshot";
}

export interface PlayerPresenceEventData {
  name: string;
  uuid: string;
}

export interface BlockChangeItem {
  x: number;
  y: number;
  z: number;
  before: string | null;
  after: string | null;
}

export interface BlockChangeEventData {
  regionId: string;
  from: [number, number, number];
  to: [number, number, number];
  changeCount: number;
  changes: BlockChangeItem[];
  truncated: boolean;
  reset: boolean;
  reason?: string;
}

export interface WorldEventData {
  dimension: string | null;
  reason?: string;
}

export interface GameEventMessage {
  type: "event";
  streamId: string;
  seq: number;
  ts: number;
  tick: number;
  event: EventKind;
  dimension: string | null;
  data: Record<string, any>;
}

export interface EntityNearConfig {
  radius?: number;
  type?: string;
  hostile?: boolean;
  cooldownTicks?: number;
}

export interface BlockRegionConfig {
  id?: string;
  from: [number, number, number];
  to: [number, number, number];
}

export interface EventSubscriptionConfig {
  events?: EventKind[];
  entityNear?: EntityNearConfig | null;
  blockRegions?: BlockRegionConfig[];
}

export interface EventSubscriptionState {
  events: EventKind[];
  entityNear: (Required<Pick<EntityNearConfig, "radius" | "cooldownTicks">> & EntityNearConfig) | null;
  blockRegions: Array<{ id: string; from: [number, number, number]; to: [number, number, number] }>;
}

export interface EventsResult {
  op: "subscribe" | "status";
  streamId: string;
  seq: number;
  cursor: string;
  inWorld: boolean;
  dimension: string | null;
  subscription: EventSubscriptionState;
  blockStatus: Array<{ id: string; active: boolean; stale: boolean; unloadedChunks: number }>;
}

export interface ChatSendResult {
  accepted: boolean;
  mode: "public" | "private";
  target?: string;
}

