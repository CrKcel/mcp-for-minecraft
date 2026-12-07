import test from "node:test";
import assert from "node:assert/strict";
import { registerWorldTools } from "../src/capabilities/index.js";
import type { Palette, PaletteEntry } from "../src/core/domain.js";
import type { PlayerState, TerrainQueryResult } from "../src/core/protocol.js";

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

test("edit_terrain dryRun returns terrain statistics", async () => {
  const { handlers } = setup({});
  const handler = handlers.get("edit_terrain");
  assert.ok(handler);
  const result = await handler({
    operation: "flatten",
    from: [0, 0],
    to: [1, 1],
    y: 63,
    layers: { top: "minecraft:grass_block", filler: "minecraft:dirt" },
    mode: "dryRun",
  });
  const payload = textPayload(result);
  assert.equal(payload.dryRun, true);
  assert.equal(payload.blocks, 12);
  assert.equal(payload.terrain.operation, "flatten");
  assert.equal(payload.terrain.filled, 12);
  assert.equal(payload.terrain.modified, 4);
  assert.equal(payload.worldSample.terrain.step, 1);
});

test("edit_terrain paint requires material", async () => {
  const { handlers } = setup({});
  const result: any = await handlers.get("edit_terrain")!({
    operation: "paint",
    from: [0, 0],
    to: [1, 1],
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /requires material/);
});

test("edit_terrain refuses to bury a non-creative player", async () => {
  let jobRan = false;
  const { handlers } = setup({
    player: { x: 0, y: 64, z: 0, creative: false, spectator: false, gameMode: "survival" },
    onRunJob: () => {
      jobRan = true;
    },
  });
  const result: any = await handlers.get("edit_terrain")!({
    operation: "flatten",
    from: [0, 0],
    to: [1, 1],
    y: 64,
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /player's feet/);
  assert.equal(jobRan, false);
});

test("edit_terrain allows flattening over a creative player without requiring movement", async () => {
  let jobRan = false;
  const { handlers } = setup({
    player: { x: 0, y: 64, z: 0, creative: true, gameMode: "creative" },
    onRunJob: () => {
      jobRan = true;
    },
  });
  const result: any = await handlers.get("edit_terrain")!({
    operation: "flatten",
    from: [0, 0],
    to: [1, 1],
    y: 64,
  });
  const payload = textPayload(result);
  assert.equal(jobRan, true);
  assert.equal(payload.playerBlock, undefined);
  assert.equal(payload.playerOverlap, undefined);
});

test("edit_terrain refuses unloaded target columns without telling LLM to move the player", async () => {
  const { handlers } = setup({ terrain: terrainResult([60, null, 60, 60]) });
  const result: any = await handlers.get("edit_terrain")!({
    operation: "flatten",
    from: [0, 0],
    to: [1, 1],
    y: 63,
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /unloaded/);
  assert.doesNotMatch(result.content[0].text, /Move closer/i);
  assert.match(result.content[0].text, /do not teleport the player/i);
});

test("edit_terrain reports a flattened site without an explicit layer top", async () => {
  const { handlers } = setup({ terrain: terrainResult([64, 64, 64, 64]) });
  const result = await handlers.get("edit_terrain")!({
    operation: "flatten",
    from: [0, 0],
    to: [1, 1],
    y: 64,
    tolerance: 1,
    mode: "dryRun",
  });
  const payload = textPayload(result);
  assert.equal(payload.terrain.modified, 0);
  assert.match(payload.hint, /No columns changed/);
});

test("edit_terrain rejects preview options outside preview mode", async () => {
  const { handlers } = setup({});
  const result: any = await handlers.get("edit_terrain")!({
    operation: "flatten",
    from: [0, 0],
    to: [1, 1],
    y: 63,
    previewHtml: true,
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /previewHtml requires mode:"preview"/);
});

test("run_build_script rejects preview options outside preview mode", async () => {
  const { handlers } = setup({});
  const result: any = await handlers.get("run_build_script")!({
    script: "b.set([0, 64, 0], 'minecraft:stone')",
    previewFocus: { from: [0, 64, 0], to: [1, 65, 1] },
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /previewFocus requires mode:"preview"/);
});

test("palette with hex returns nearest-colour results", async () => {
  const { handlers } = setup({});
  const result = await handlers.get("palette")!({ hex: "#898989" });
  const payload = textPayload(result);
  assert.equal(payload.target, "#898989");
  assert.ok(payload.results.length > 0);
  assert.equal(typeof payload.results[0].distance, "number");
  const distances = payload.results.map((entry: { distance: number }) => entry.distance);
  for (let i = 1; i < distances.length; i++) {
    assert.ok(distances[i - 1] <= distances[i]);
  }
});

test("palette filters by id prefix, contains and regex", async () => {
  const { handlers } = setup({});
  const prefix = textPayload(await handlers.get("palette")!({ idPrefix: "minecraft:st" }));
  assert.deepEqual(prefix.blocks.map((entry: { id: string }) => entry.id), ["minecraft:stone"]);

  const contains = textPayload(await handlers.get("palette")!({ idContains: "grass" }));
  assert.deepEqual(contains.blocks.map((entry: { id: string }) => entry.id), ["minecraft:grass_block"]);

  const regex = textPayload(await handlers.get("palette")!({ idRegex: "^minecraft:(dirt|stone)$" }));
  assert.deepEqual(
    regex.blocks.map((entry: { id: string }) => entry.id).sort(),
    ["minecraft:dirt", "minecraft:stone"],
  );
});

test("palette validate flags unknown ids and invalid properties", async () => {
  const { handlers } = setup({});
  const payload = textPayload(
    await handlers.get("palette")!({
      blocks: ["minecraft:stone", "stone", "minecraft:stoen", "minecraft:stone[facing=north]"],
    }),
  );
  assert.equal(payload.total, 4);
  assert.equal(payload.valid, 2);
  assert.equal(payload.invalid, 2);
  assert.equal(payload.blocks[0].valid, true);
  assert.equal(payload.blocks[1].valid, true, "namespace-less ids are normalized");
  assert.equal(payload.blocks[2].valid, false);
  assert.equal(payload.blocks[3].valid, false);
  assert.deepEqual(payload.blocks[3].unknownProperties, ["facing"]);
});

test("inspect_terrain embeds ASCII landform/elevation maps and omits them when mapSize:0", async () => {
  const { handlers } = setup({});
  const withMap = textPayload(
    await handlers.get("inspect_terrain")!({
      from: [0, 0],
      to: [3, 3],
    }),
  );
  assert.equal(typeof withMap.map, "string");
  assert.ok(withMap.map.includes("[Landform]"));
  assert.ok(withMap.map.includes("[Elevation]"));

  const withoutMap = textPayload(
    await handlers.get("inspect_terrain")!({
      from: [0, 0],
      to: [3, 3],
      mapSize: 0,
    }),
  );
  assert.equal(withoutMap.map, undefined);
});
