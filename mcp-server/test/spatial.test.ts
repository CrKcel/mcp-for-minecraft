import assert from "node:assert/strict";
import test from "node:test";
import { formatCuboidView, mergeCuboids } from "../src/capabilities/perception/spatial/cuboidMerge.js";
import { renderAsciiSlices } from "../src/capabilities/perception/spatial/asciiSlices.js";
import { renderTerrainAsciiMap } from "../src/capabilities/perception/spatial/terrainMap.js";
import { formatSpaceCavities, formatSpaceRadar } from "../src/capabilities/perception/spatial/spaceFormat.js";
import { queryToolDefinitions } from "../src/capabilities/perception/queryTools.js";
import type { TerrainSample } from "../src/core/domain.js";

test("mergeCuboids losslessly reconstructs a 10x5x10 hollow room with high compression", () => {
  const blockTable = [
    "minecraft:stone_bricks",
    "minecraft:oak_planks",
    "minecraft:glass_pane[east=true,west=true]",
    "minecraft:chest[facing=north]",
  ];
  const cells: Array<[number, number, number, number]> = [];
  const expected = new Map<string, string>();

  // Floor (y=64): oak_planks 10x1x10
  for (let x = 0; x < 10; x++) {
    for (let z = 0; z < 10; z++) {
      cells.push([x, 64, z, 1]);
      expected.set(`${x},64,${z}`, "oak_planks");
    }
  }
  // 4 walls (y=65..68): stone_bricks, with a window on north wall (z=0, x=4..5, y=66..67)
  for (let y = 65; y <= 68; y++) {
    for (let x = 0; x < 10; x++) {
      for (let z = 0; z < 10; z++) {
        if (x === 0 || x === 9 || z === 0 || z === 9) {
          const isWindow = z === 0 && (x === 4 || x === 5) && (y === 66 || y === 67);
          const idx = isWindow ? 2 : 0;
          cells.push([x, y, z, idx]);
          expected.set(`${x},${y},${z}`, isWindow ? "glass_pane[east=true,west=true]" : "stone_bricks");
        }
      }
    }
  }
  // Single chest inside
  cells.push([2, 65, 2, 3]);
  expected.set("2,65,2", "chest[facing=north]");

  const merged = mergeCuboids({
    from: [0, 64, 0],
    to: [9, 68, 9],
    blockTable,
    cells,
  });

  // Compression check: 245 blocks -> <= 12 primitives
  assert.equal(merged.totalBlocks, expected.size);
  assert.ok(merged.totalPrimitives <= 12, `expected <= 12 primitives, got ${merged.totalPrimitives}`);

  // Exact lossless reconstruction check (no missing, no duplicates, no overlaps)
  const reconstructed = new Map<string, string>();
  for (const prim of merged.primitives) {
    for (let x = prim.from[0]; x <= prim.to[0]; x++) {
      for (let y = prim.from[1]; y <= prim.to[1]; y++) {
        for (let z = prim.from[2]; z <= prim.to[2]; z++) {
          const key = `${x},${y},${z}`;
          assert.equal(reconstructed.has(key), false, `overlapping cell at ${key}`);
          reconstructed.set(key, prim.block);
        }
      }
    }
  }
  assert.equal(reconstructed.size, expected.size);
  for (const [key, block] of expected.entries()) {
    assert.equal(reconstructed.get(key), block);
  }

  const text = formatCuboidView([0, 64, 0], [9, 68, 9], merged);
  assert.ok(text.includes("oak_planks (100):"));
  assert.ok(text.includes("box [0,64,0]..[9,64,9] (10x1x10)"));
  assert.ok(text.includes("at [2,65,2]"));
});

test("renderAsciiSlices merges consecutive identical Y layers and marks player", () => {
  const blockTable = ["minecraft:stone_bricks", "minecraft:oak_door[facing=north]"];
  const cells: Array<[number, number, number, number]> = [];
  for (let y = 65; y <= 67; y++) {
    for (let x = 0; x < 5; x++) {
      for (let z = 0; z < 5; z++) {
        if (x === 0 || x === 4 || z === 0 || z === 4) {
          cells.push([x, y, z, x === 2 && z === 0 && y < 67 ? 1 : 0]);
        }
      }
    }
  }

  const sliced = renderAsciiSlices({
    from: [0, 65, 0],
    to: [4, 67, 4],
    blockTable,
    cells,
    axis: "y",
    playerPos: [2.5, 65, 2.5],
  });

  // y=65 has player @, y=66 has door without @, y=67 has solid north wall -> 3 distinct runs
  assert.equal(sliced.runs.length, 3);
  assert.ok(sliced.text.includes("@=player"));
  assert.ok(sliced.text.includes("D=oak_door"));

  // Without player, y=65..66 are identical -> merged into 1 run + y=67 = 2 runs
  const merged = renderAsciiSlices({
    from: [0, 65, 0],
    to: [4, 67, 4],
    blockTable,
    cells,
    axis: "y",
  });
  assert.equal(merged.runs.length, 2);
  assert.equal(merged.runs[0].fromCoord, 65);
  assert.equal(merged.runs[0].toCoord, 66);
  assert.ok(merged.text.includes("[y=65..66 (2 identical layers)]"));
});

test("renderTerrainAsciiMap distinguishes water, trees, built surfaces, and player", () => {
  const width = 4;
  const depth = 4;
  const size = width * depth;
  const groundY = new Array<number>(size).fill(64);
  const topY = new Array<number>(size).fill(64);
  const waterDepth = new Array<number>(size).fill(0);
  const surface = new Array<number>(size).fill(0);
  const blockTable = ["minecraft:grass_block", "minecraft:stone_bricks"];

  // Row 0: deep water
  for (let x = 0; x < 4; x++) {
    groundY[x] = 60;
    waterDepth[x] = 4;
  }
  // Row 1: trees (topY - groundY >= 2)
  for (let x = 0; x < 4; x++) {
    topY[4 + x] = 69;
  }
  // Row 2: built surface
  for (let x = 0; x < 4; x++) {
    surface[8 + x] = 1;
  }

  const sample: TerrainSample = {
    from: [0, 0],
    to: [3, 3],
    step: 1,
    width,
    depth,
    sampledTo: [3, 3],
    groundY,
    topY,
    waterDepth,
    surface,
    blockTable,
  };

  const map = renderTerrainAsciiMap(sample, { mapSize: 4, playerPos: [1, 64, 3] });
  assert.equal(map.landform[0], "≈≈≈≈");
  assert.equal(map.landform[1], "TTTT");
  assert.equal(map.landform[2], "####");
  assert.equal(map.landform[3], ".@..");
  assert.ok(map.text.includes("[Landform]"));
  assert.ok(map.text.includes("[Elevation]"));
});

test("formatSpaceRadar and formatSpaceCavities produce concise structured text", () => {
  const radarText = formatSpaceRadar({
    kind: "space",
    mode: "radar",
    dimension: "minecraft:overworld",
    source: "server",
    authoritative: true,
    jobActive: false,
    jobId: null,
    jobDone: 0,
    jobTotal: 0,
    minY: -64,
    maxY: 319,
    loadedChunks: 4,
    unloadedChunks: 0,
    unloaded: [],
    center: [10, 64, 20],
    radius: 12,
    sectors: [
      { dir: "N", wallDist: 3, wallBlock: "stone_bricks", opening: "door", openingDist: 3 },
      { dir: "E", dropDist: 5, dropDepth: 6, hazard: "lava", hazardDist: 4 },
    ],
    pois: {
      container: { count: 2, nearest: [{ block: "chest", pos: [11, 64, 19], dist: 1.4 }] },
    },
  });
  assert.ok(radarText.includes("N : wall 3m (stone_bricks), door@3m"));
  assert.ok(radarText.includes("E : open >=12m, drop -6m@5m, hazard:lava@4m"));
  assert.ok(radarText.includes("container (2): chest@[11,64,19](1.4m) (+1 more)"));

  const cavitiesText = formatSpaceCavities({
    kind: "space",
    mode: "cavities",
    dimension: "minecraft:overworld",
    source: "server",
    authoritative: true,
    jobActive: false,
    jobId: null,
    jobDone: 0,
    jobTotal: 0,
    minY: -64,
    maxY: 319,
    loadedChunks: 4,
    unloadedChunks: 0,
    unloaded: [],
    from: [0, 60, 0],
    to: [20, 75, 20],
    totalSpaces: 2,
    truncated: false,
    playerInSpace: "S1",
    spaces: [
      {
        id: "S1",
        from: [2, 64, 2],
        to: [8, 64, 8],
        cells: 49,
        outdoor: false,
        avgClearance: 3.5,
        avgLight: 12,
        floor: "oak_planks",
        portals: ["door@[5,64,2]"],
        pois: ["chest@[3,64,3]"],
      },
    ],
    links: [{ from: "S1", to: "S2", via: "door", pos: [5, 64, 2] }],
  });
  assert.ok(cavitiesText.includes("S1 [YOU] (indoor): [2,64,2]..[8,64,8]"));
  assert.ok(cavitiesText.includes("S1 <-> S2 via door @[5,64,2]"));
});

test("query_blocks defaults to boxes view and rejects get_heightmap registration", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const fakeMod = {
    connected: true,
    compatibilityError: null,
    async ensureConnected() {},
    async getPlayerState() {
      return { inWorld: true, x: 1, y: 64, z: 1 };
    },
    async worldQuery(payload: Record<string, unknown>) {
      calls.push(payload);
      return {
        kind: "blocks",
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
        from: [0, 64, 0],
        to: [2, 64, 2],
        clampedY: false,
        scanned: 9,
        matched: 9,
        returned: 9,
        truncated: false,
        compact: true,
        blockTable: ["minecraft:stone"],
        cells: [
          [0, 64, 0, 0], [1, 64, 0, 0], [2, 64, 0, 0],
          [0, 64, 1, 0], [1, 64, 1, 0], [2, 64, 1, 0],
          [0, 64, 2, 0], [1, 64, 2, 0], [2, 64, 2, 0],
        ],
        blocks: [],
        counts: [{ block: "minecraft:stone", count: 9 }],
        states: [{ block: "minecraft:stone", count: 9 }],
        distinct: 1,
      };
    },
  } as any;

  const tools = queryToolDefinitions(fakeMod);
  const names = tools.map((t) => t.name);
  assert.ok(names.includes("query_blocks"));
  assert.ok(names.includes("inspect_terrain"));
  assert.ok(names.includes("inspect_space"));
  assert.equal(names.includes("get_heightmap"), false);

  const queryBlocks = tools.find((t) => t.name === "query_blocks")!;
  const res = await queryBlocks.handler({ from: [0, 64, 0], to: [2, 64, 2] }, {});
  const text = (res.content[0] as { text: string }).text;
  assert.equal(calls[0].compact, true);
  assert.ok(text.includes("box [0,64,0]..[2,64,2] (3x1x3)"));
});
