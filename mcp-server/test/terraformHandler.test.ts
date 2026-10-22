import test from "node:test";
import assert from "node:assert/strict";
import { registerWorldTools } from "../src/tools.js";
import type {
  Palette,
  PaletteEntry,
  PlayerState,
  TerrainQueryResult,
} from "../src/types.js";

process.env.MCP_MC_SANDBOX_INLINE = "1";

const blockIds = ["minecraft:stone", "minecraft:dirt", "minecraft:grass_block", "minecraft:air"];
const blocks: PaletteEntry[] = blockIds
  .filter((id) => id !== "minecraft:air")
  .map((id) => ({ id, hex: "#888888", category: "other", tags: [], full: true }));
const palette: Palette = { mc: "test", hash: "test", blocks, allBlocks: blockIds };

function terrainResult(ground: Array<number | null>): TerrainQueryResult {
  const size = ground.length;
  return {
    kind: "terrain",
    dimension: "minecraft:overworld",
    source: "server",
    authoritative: true,
    paused: false,
    windowActive: true,
    serverPaused: false,
    jobActive: false,
    jobId: null,
    jobDone: 0,
    jobTotal: 0,
    minY: -64,
    maxY: 319,
    loadedChunks: 1,
    unloadedChunks: 0,
    unloaded: [],
    from: [0, 0],
    to: [1, 1],
    step: 1,
    width: 2,
    depth: 2,
    sampledTo: [1, 1],
    groundY: ground,
    topY: ground.map((value) => value),
    waterDepth: ground.map((value) => (value === null ? null : 0)),
    surface: ground.map((value) => (value === null ? null : 0)),
    blockTable: ["minecraft:grass_block"],
    requestedColumns: size,
    samples: size,
    maxSamples: 65_536,
    maxScanDepth: 96,
    includeBiome: false,
    loadedSamples: ground.filter((value) => value !== null).length,
    unloadedSamples: ground.filter((value) => value === null).length,
    emptyColumns: 0,
    noGroundColumns: 0,
    scanned: size,
  };
}

function setup(options: {
  player?: Partial<PlayerState>;
  terrain?: TerrainQueryResult;
  onRunJob?: () => void;
}) {
  const handlers = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const server = {
    registerTool(name: string, _definition: unknown, handler: (args: Record<string, unknown>) => Promise<unknown>) {
      handlers.set(name, handler);
      return { name, enabled: true, enable() {}, disable() {} };
    },
  };
  const player: PlayerState = {
    inWorld: true,
    singleplayer: true,
    opLevel: 2,
    strategy: "direct",
    x: 20,
    y: 100,
    z: 20,
    dimension: "minecraft:overworld",
    minY: -64,
    maxY: 319,
    ...options.player,
  };
  const mod = {
    compatibilityError: null,
    ensureConnected: async () => {},
    getPlayerState: async () => player,
    getPalette: async () => palette,
    worldQuery: async (payload: Record<string, unknown>) => {
      if (payload.kind === "terrain") {
        return options.terrain ?? terrainResult([60, 60, 60, 60]);
      }
      throw new Error(`unexpected query: ${String(payload.kind)}`);
    },
    runJob: async () => {
      options.onRunJob?.();
      return { status: "done", jobId: "j_test", placed: 0, skipped: 0, total: 0 };
    },
  };
  registerWorldTools(server as never, mod as never);
  return { handlers, player, mod };
}

function textPayload(result: any): any {
  assert.equal(result.isError, undefined);
  assert.equal(result.content[0].type, "text");
  return JSON.parse(result.content[0].text);
}

test("inspect_terrain returns a report and site candidates", async () => {
  const { handlers } = setup({});
  const result = await handlers.get("inspect_terrain")!({
    from: [0, 0],
    to: [1, 1],
    includeBiome: false,
    site: { width: 2, depth: 2, tolerance: 1 },
  });
  const payload = textPayload(result);
  assert.equal(payload.kind, "terrainReport");
  assert.equal(payload.height.min, 60);
  assert.equal(payload.height.max, 60);
  assert.equal(payload.surfaces.blocks[0].id, "minecraft:grass_block");
  assert.ok(Array.isArray(payload.sites));
  assert.equal(payload.sites.length, 1);
  assert.equal(payload.sites[0].suggestedGroundY, 60);
});

test("terraform dryRun returns terrain statistics", async () => {
  const { handlers } = setup({});
  const handler = handlers.get("terraform");
  assert.ok(handler);
  const result = await handler({
    operation: "flatten",
    from: [0, 0],
    to: [1, 1],
    y: 63,
    layers: { top: "minecraft:grass_block", filler: "minecraft:dirt" },
    dryRun: true,
  });
  const payload = textPayload(result);
  assert.equal(payload.dryRun, true);
  assert.equal(payload.blocks, 12);
  assert.equal(payload.terrain.operation, "flatten");
  assert.equal(payload.terrain.filled, 12);
  assert.equal(payload.terrain.modified, 4);
  assert.equal(payload.worldSample.terrain.step, 1);
});

test("terraform paint requires material", async () => {
  const { handlers } = setup({});
  const result: any = await handlers.get("terraform")!({
    operation: "paint",
    from: [0, 0],
    to: [1, 1],
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /requires material/);
});

test("terraform refuses to bury the player", async () => {
  let jobRan = false;
  const { handlers } = setup({
    player: { x: 0, y: 64, z: 0 },
    onRunJob: () => {
      jobRan = true;
    },
  });
  const result: any = await handlers.get("terraform")!({
    operation: "flatten",
    from: [0, 0],
    to: [1, 1],
    y: 64,
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /player's feet/);
  assert.equal(jobRan, false);
});

test("terraform refuses unloaded target columns for placement", async () => {
  const { handlers } = setup({ terrain: terrainResult([60, null, 60, 60]) });
  const result: any = await handlers.get("terraform")!({
    operation: "flatten",
    from: [0, 0],
    to: [1, 1],
    y: 63,
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /unloaded/);
});

test("terraform reports a flattened site without an explicit layer top", async () => {
  const { handlers } = setup({ terrain: terrainResult([64, 64, 64, 64]) });
  const result = await handlers.get("terraform")!({
    operation: "flatten",
    from: [0, 0],
    to: [1, 1],
    y: 64,
    tolerance: 1,
    dryRun: true,
  });
  const payload = textPayload(result);
  assert.equal(payload.terrain.modified, 0);
  assert.match(payload.hint, /No columns changed/);
});
