import test from "node:test";
import assert from "node:assert/strict";
import { registerWorldTools } from "../src/capabilities/index.js";
import type { Palette, PaletteEntry } from "../src/core/domain.js";
import type { PlayerState, ScreenshotResult, TerrainQueryResult } from "../src/core/protocol.js";

process.env.MCP_MC_SANDBOX_INLINE = "1";

const blockIds = ["minecraft:stone", "minecraft:oak_planks", "minecraft:grass_block", "minecraft:air"];
const blocks: PaletteEntry[] = blockIds
  .filter((id) => id !== "minecraft:air")
  .map((id) => ({ id, hex: "#888888", category: "other", tags: [], full: true }));
const palette: Palette = { mc: "test", hash: "test", blocks, allBlocks: blockIds };

function setup(options: {
  player?: Partial<PlayerState>;
  screenshot?: Partial<ScreenshotResult>;
  terrain?: TerrainQueryResult;
  jobStatus?: "done" | "running";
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
    creative: true,
    spectator: false,
    gameMode: "creative",
    opLevel: 2,
    strategy: "direct",
    x: 5,
    y: 64,
    z: 5,
    eyeY: 65.62,
    yaw: 0,
    pitch: 0,
    fov: 70,
    renderDistance: 12,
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
      if (payload.kind === "terrain" && options.terrain) {
        return options.terrain;
      }
      throw new Error(`unexpected query: ${String(payload.kind)}`);
    },
    runJob: async () => ({
      status: options.jobStatus ?? "done",
      jobId: "j_creative",
      placed: 1,
      skipped: 0,
      total: 1,
      warnings: [],
    }),
    screenshot: async (): Promise<ScreenshotResult> => ({
      pngBase64: "AAAA",
      width: 640,
      height: 360,
      originalWidth: 640,
      originalHeight: 360,
      scale: 1,
      maxWidth: 0,
      fov: 70,
      settleTicks: 4,
      framesRendered: 4,
      allSectionsRendered: true,
      camera: {
        x: 0,
        y: 70,
        z: 0,
        yaw: 0,
        pitch: 0,
        fov: 70,
        chunkLoaded: true,
        inSolid: false,
        inFluid: false,
      },
      cameraWarnings: [],
      ...options.screenshot,
    }),
  };
  registerWorldTools(server as never, mod as never);
  return { handlers, player };
}

function textPayload(result: any): any {
  assert.equal(result.isError, undefined);
  assert.equal(result.content[0].type, "text");
  return JSON.parse(result.content[0].text);
}

test("creative run_build_script omits playerBlock/playerOverlap and suppresses overlap warnings", async () => {
  const { handlers } = setup({ player: { x: 5, y: 64, z: 5, creative: true, gameMode: "creative" } });
  const dryRun = textPayload(
    await handlers.get("run_build_script")!({
      anchor: [5, 64, 5],
      script: `b.set(b.origin(), "minecraft:stone"); b.set(b.origin().above(1), "minecraft:air");`,
      mode: "dryRun",
    }),
  );
  assert.equal(dryRun.playerBlock, undefined);
  assert.equal(dryRun.playerOverlap, undefined);
  assert.deepEqual(dryRun.warnings, []);

  const placed = textPayload(
    await handlers.get("run_build_script")!({
      anchor: [5, 64, 5],
      script: `b.set(b.origin(), "minecraft:stone");`,
      mode: "place",
    }),
  );
  assert.equal(placed.playerBlock, undefined);
  assert.deepEqual(placed.warnings, []);
});

test("running creative build job reminds the player not to move far away instead of teleporting", async () => {
  const { handlers } = setup({ jobStatus: "running" });
  const placed = textPayload(
    await handlers.get("run_build_script")!({
      anchor: [100, 64, 100],
      script: `b.set(b.origin(), "minecraft:stone");`,
      mode: "place",
    }),
  );
  assert.match(placed.hint, /Remind the player not to move far away/i);
  assert.match(placed.hint, /do not teleport the player/i);
});

test("capture_view unloaded camera chunk error does not instruct LLM to move the player", async () => {
  const { handlers } = setup({
    screenshot: {
      camera: {
        x: 500,
        y: 80,
        z: 500,
        yaw: 0,
        pitch: 0,
        fov: 70,
        chunkLoaded: false,
        inSolid: false,
        inFluid: false,
      },
    },
  });
  const result: any = await handlers.get("capture_view")!({
    mode: "camera",
    pos: [500, 80, 500],
  });
  assert.equal(result.isError, true);
  assert.doesNotMatch(result.content[0].text, /move the player closer/i);
  assert.match(result.content[0].text, /do not teleport the player/i);
});

test("inspect_terrain ranks sites from region center rather than player position by default", async () => {
  const width = 6;
  const depth = 6;
  const total = width * depth;
  const terrain: TerrainQueryResult = {
    kind: "terrain",
    dimension: "minecraft:overworld",
    source: "server",
    authoritative: true,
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
    to: [5, 5],
    step: 1,
    width,
    depth,
    sampledTo: [5, 5],
    groundY: new Array(total).fill(64),
    topY: new Array(total).fill(64),
    waterDepth: new Array(total).fill(0),
    surface: new Array(total).fill(0),
    blockTable: ["minecraft:grass_block"],
    requestedColumns: total,
    samples: total,
    maxSamples: 65_536,
    maxScanDepth: 96,
    includeBiome: false,
    loadedSamples: total,
    unloadedSamples: 0,
    emptyColumns: 0,
    noGroundColumns: 0,
    scanned: total,
  };
  const nearCornerA = setup({ player: { x: 0, y: 64, z: 0 }, terrain });
  const nearCornerB = setup({ player: { x: 5, y: 64, z: 5 }, terrain });

  const reportA = textPayload(
    await nearCornerA.handlers.get("inspect_terrain")!({
      from: [0, 0],
      to: [5, 5],
      includeBiome: false,
      mapSize: 0,
      site: { width: 2, depth: 2, tolerance: 0, limit: 1 },
    }),
  );
  const reportB = textPayload(
    await nearCornerB.handlers.get("inspect_terrain")!({
      from: [0, 0],
      to: [5, 5],
      includeBiome: false,
      mapSize: 0,
      site: { width: 2, depth: 2, tolerance: 0, limit: 1 },
    }),
  );
  assert.deepEqual(reportA.sites[0].from, reportB.sites[0].from);
  assert.deepEqual(reportA.sites[0].to, reportB.sites[0].to);
});
