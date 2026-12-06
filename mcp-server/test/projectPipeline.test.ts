import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildToolDefinitions } from "../src/capabilities/build/buildTool.js";
import { renderIsometric } from "../src/capabilities/build/preview/render.js";
import { ProjectStore, validateProjectId } from "../src/capabilities/build/project/store.js";
import { packJobChunks } from "../src/core/opCodec.js";
import type { JobPayload, Op, Palette } from "../src/core/domain.js";
import type { ModClient } from "../src/core/modClient.js";
import type { BlockQueryResult, JobResult, PlayerState } from "../src/core/protocol.js";

const PALETTE: Palette = {
  mc: "1.21.4",
  hash: "test",
  blocks: [
    { id: "minecraft:grass_block", hex: "#5d9b47", category: "natural", tags: [], full: true },
    { id: "minecraft:stone_bricks", hex: "#7a7a7a", category: "stone", tags: [], full: true },
    { id: "minecraft:oak_planks", hex: "#a2824e", category: "planks", tags: [], full: true },
    { id: "minecraft:spruce_planks", hex: "#6f4e2a", category: "planks", tags: [], full: true },
    { id: "minecraft:glass", hex: "#cceeff", category: "glass", tags: [], full: true },
  ],
  allBlocks: [
    "minecraft:air",
    "minecraft:grass_block",
    "minecraft:stone_bricks",
    "minecraft:oak_planks",
    "minecraft:spruce_planks",
    "minecraft:glass",
  ],
};

function createMockMod(initialWorld: Op[]) {
  const world = new Map<string, string>();
  for (const op of initialWorld) {
    world.set(`${op.x},${op.y},${op.z}`, op.block);
  }
  const submittedJobs: JobPayload[] = [];
  let entitySeq = 1;

  const player: PlayerState = {
    inWorld: true,
    x: 0,
    y: 64,
    z: 0,
    dimension: "minecraft:overworld",
    creative: true,
    opLevel: 4,
    strategy: "direct",
    minY: -64,
    maxY: 319,
  };

  const mod = {
    connected: true,
    compatibilityError: null,
    async ensureConnected() {},
    async getPlayerState() {
      return player;
    },
    async getPalette() {
      return PALETTE;
    },
    async worldQuery(query: { kind: string; from: [number, number, number]; to: [number, number, number] }) {
      if (query.kind !== "blocks") {
        throw new Error(`Unexpected query kind ${query.kind}`);
      }
      const [x0, y0, z0] = query.from;
      const [x1, y1, z1] = query.to;
      const blockTable: string[] = [];
      const tableIdx = new Map<string, number>();
      const cells: Array<[number, number, number, number]> = [];
      for (const [key, block] of world) {
        if (block === "minecraft:air") continue;
        const [x, y, z] = key.split(",").map(Number);
        if (x >= x0 && x <= x1 && y >= y0 && y <= y1 && z >= z0 && z <= z1) {
          let idx = tableIdx.get(block);
          if (idx === undefined) {
            idx = blockTable.length;
            blockTable.push(block);
            tableIdx.set(block, idx);
          }
          cells.push([x, y, z, idx]);
        }
      }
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
        from: query.from,
        to: query.to,
        clampedY: false,
        scanned: cells.length,
        matched: cells.length,
        returned: cells.length,
        truncated: false,
        blocks: [],
        counts: [],
        distinct: blockTable.length,
        compact: true,
        blockTable,
        cells,
      } satisfies BlockQueryResult;
    },
    async runJob(payload: JobPayload): Promise<JobResult> {
      submittedJobs.push(payload);
      for (const op of payload.ops) {
        if (op.block === "minecraft:air") {
          world.delete(`${op.x},${op.y},${op.z}`);
        } else {
          world.set(`${op.x},${op.y},${op.z}`, op.block);
        }
      }
      const spawnedEntities = payload.entityOps.map(() => `00000000-0000-4000-8000-${String(entitySeq++).padStart(12, "0")}`);
      return {
        status: "done",
        jobId: `j_${submittedJobs.length}`,
        strategy: "direct",
        total: payload.ops.length + payload.dataOps.length + payload.entityOps.length + (payload.removeEntities?.length ?? 0),
        placed: payload.ops.length,
        skipped: 0,
        dataApplied: payload.dataOps.length,
        entitiesApplied: payload.entityOps.length,
        entitiesRemoved: payload.removeEntities?.length ?? 0,
        spawnedEntities,
        skipReasons: {},
        skippedSamples: [],
        warnings: [],
      };
    },
  } as unknown as ModClient;

  return { mod, world, submittedJobs };
}

function parseToolJson(res: { content: Array<{ type: string; text?: string }> }): Record<string, any> {
  const textPart = res.content.find((c) => c.type === "text");
  assert.ok(textPart?.text, "Expected text content in tool response");
  return JSON.parse(textPart.text);
}

test("packJobChunks attaches removeEntities to the final frame", () => {
  const chunks = packJobChunks(
    [{ x: 0, y: 64, z: 0, block: "minecraft:stone_bricks" }],
    [],
    [],
    4000,
    ["11111111-1111-4111-8111-111111111111"],
  );
  assert.equal(chunks.length, 1);
  assert.deepEqual(chunks[0].removeEntities, ["11111111-1111-4111-8111-111111111111"]);
});

test("renderIsometric counts coordinates omitted from new revision as removed when beforeOps is provided", () => {
  const beforeOps: Op[] = [
    { x: 0, y: 64, z: 0, block: "minecraft:stone_bricks" },
    { x: 1, y: 64, z: 0, block: "minecraft:stone_bricks" },
  ];
  const afterOps: Op[] = [
    { x: 0, y: 64, z: 0, block: "minecraft:oak_planks" },
    { x: 2, y: 64, z: 0, block: "minecraft:spruce_planks" },
  ];
  const rendered = renderIsometric(afterOps, PALETTE, {
    size: 256,
    diffMode: "highlight",
    beforeOps,
  });
  assert.deepEqual(rendered.diff, { added: 1, replaced: 1, removed: 1 });
});

test("ProjectStore validates project ids and persists across instances", () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "mcp-proj-store-"));
  const prevEnv = process.env.MCP_MC_PROJECTS_DIR;
  process.env.MCP_MC_PROJECTS_DIR = tmpDir;
  try {
    assert.throws(() => validateProjectId("../escape"), /Invalid project id/);
    assert.equal(validateProjectId("cottage_01"), "cottage_01");

    const store1 = new ProjectStore();
    store1.saveMeta({
      id: "cottage_01",
      anchor: [0, 64, 0],
      dimension: "minecraft:overworld",
      headRev: 1,
      appliedRev: null,
      baselines: { v1: 1 },
      createdAt: 1000,
      updatedAt: 2000,
    });

    const store2 = new ProjectStore();
    const list = store2.listProjects();
    assert.equal(list.length, 1);
    assert.equal(list[0].id, "cottage_01");
    assert.deepEqual(list[0].baselines, { v1: 1 });
    assert.equal(store2.deleteProject("cottage_01"), true);
    assert.equal(store2.listProjects().length, 0);
  } finally {
    if (prevEnv === undefined) delete process.env.MCP_MC_PROJECTS_DIR;
    else process.env.MCP_MC_PROJECTS_DIR = prevEnv;
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("end-to-end stateful project lifecycle: iterate, diff preview, baseline sync, entity removal, checkout, and teardown", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "mcp-proj-e2e-"));
  const prevEnv = process.env.MCP_MC_PROJECTS_DIR;
  const prevInline = process.env.MCP_MC_SANDBOX_INLINE;
  process.env.MCP_MC_PROJECTS_DIR = tmpDir;
  process.env.MCP_MC_SANDBOX_INLINE = "1";

  try {
    // Original world has a grass floor at y=63 and a pre-existing grass block at (3,65,0)
    const { mod, world, submittedJobs } = createMockMod([
      { x: 0, y: 63, z: 0, block: "minecraft:grass_block" },
      { x: 1, y: 63, z: 0, block: "minecraft:grass_block" },
      { x: 2, y: 63, z: 0, block: "minecraft:grass_block" },
      { x: 3, y: 65, z: 0, block: "minecraft:grass_block" },
    ]);
    const tool = buildToolDefinitions(mod)[0];

    // 1. Create project rev 1 in preview mode
    const r1 = parseToolJson(
      await tool.handler(
        {
          project: "cottage",
          anchor: [0, 64, 0],
          mode: "preview",
          params: { roofLen: 4 },
          note: "initial shell",
          modules: {
            shell: `
              const o = b.origin();
              b.box(o, o.add(2, 0, 0), "stone_bricks");
              b.mark("roof_origin", o.above(1));
            `,
          },
        },
        {},
      ),
    );
    assert.equal(r1.project, "cottage");
    assert.equal(r1.rev, 1);
    assert.equal(r1.appliedRev, null);
    assert.deepEqual(r1.marks.roof_origin, [0, 65, 0]);
    assert.equal(submittedJobs.length, 0);

    // 2. Iterate rev 2: add roof + itemFrame entity without resending shell; preview diff against previous
    const r2 = parseToolJson(
      await tool.handler(
        {
          project: "cottage",
          mode: "preview",
          compareTo: "previous",
          previewDiff: "highlight",
          baseline: "v1-full",
          note: "add roof and sign frame",
          modules: {
            roof: `
              const ro = b.mark("roof_origin");
              b.box(ro, ro.add(params.roofLen - 1, 0, 0), "spruce_planks");
              b.itemFrame(ro.add(0, 1, 0), { facing: "up", item: "minecraft:oak_planks" });
            `,
          },
        },
        {},
      ),
    );
    assert.equal(r2.rev, 2);
    assert.equal(r2.baseline, "v1-full");
    assert.equal(r2.revisionDiff.added, 4);
    assert.equal(r2.revisionDiff.entitiesToSpawn, 1);
    assert.equal(r2.image.diff.added, 4);

    // 3. Apply rev 2 to world (captures baseline including pre-existing grass at 3,65,0)
    const rApply = parseToolJson(
      await tool.handler({ project: "cottage", action: "apply", mode: "place" }, {}),
    );
    assert.equal(rApply.appliedRev, 2);
    assert.equal(submittedJobs.length, 1);
    assert.equal(submittedJobs[0].ops.length, 7); // 3 shell + 4 roof
    assert.equal(submittedJobs[0].entityOps.length, 1);
    assert.equal(world.get("3,65,0"), "minecraft:spruce_planks");

    // 4. Iterate rev 3: shrink roofLen from 4 -> 2 and move itemFrame -> place incrementally
    const r3 = parseToolJson(
      await tool.handler(
        {
          project: "cottage",
          mode: "place",
          params: { roofLen: 2 },
          note: "shrink roof overhang and move frame",
          modules: {
            roof: `
              const ro = b.mark("roof_origin");
              b.box(ro, ro.add(params.roofLen - 1, 0, 0), "spruce_planks");
              b.itemFrame(ro.add(1, 1, 0), { facing: "up", item: "minecraft:oak_planks" });
            `,
          },
        },
        {},
      ),
    );
    assert.equal(r3.rev, 3);
    assert.equal(r3.appliedRev, 3);
    assert.equal(submittedJobs.length, 2);
    const syncJob = submittedJobs[1];
    // Only the 2 removed roof blocks should be sent: (2,65,0)->air, (3,65,0)->grass_block (restored from baseline!)
    assert.equal(syncJob.ops.length, 2);
    assert.equal(world.get("2,65,0"), undefined); // restored to air
    assert.equal(world.get("3,65,0"), "minecraft:grass_block"); // restored to pre-build grass!
    // Old entity UUID removed, new entity spawned
    assert.deepEqual(syncJob.removeEntities, ["00000000-0000-4000-8000-000000000001"]);
    assert.equal(syncJob.entityOps.length, 1);

    // 5. Script error does not advance headRev
    const rErr = parseToolJson(
      await tool.handler(
        {
          project: "cottage",
          mode: "preview",
          modules: { roof: `throw new Error("broken roof");` },
        },
        {},
      ),
    );
    assert.equal(rErr.revisionSaved, false);
    assert.match(rErr.error, /broken roof/);

    // 6. Inspect returns code when requested and confirms headRev is still 3
    const rInspect = parseToolJson(
      await tool.handler({ project: "cottage", action: "inspect", module: "roof" }, {}),
    );
    assert.equal(rInspect.headRev, 3);
    assert.equal(rInspect.appliedRev, 3);
    const roofMod = rInspect.modules.find((m: any) => m.name === "roof");
    assert.ok(roofMod.code.includes("params.roofLen"));

    // 7. Checkout baseline "v1-full" (rev 2) and place -> restores 4-block roof
    const rCheckout = parseToolJson(
      await tool.handler(
        { project: "cottage", action: "checkout", baseline: "v1-full", mode: "place" },
        {},
      ),
    );
    assert.equal(rCheckout.checkedOutRev, 2);
    assert.equal(rCheckout.appliedRev, 2);
    assert.equal(world.get("3,65,0"), "minecraft:spruce_planks");
    assert.deepEqual(submittedJobs[2].removeEntities, ["00000000-0000-4000-8000-000000000002"]);

    // 8. Teardown restores everything to baseline and removes tracked entity
    const rTeardown = parseToolJson(
      await tool.handler({ project: "cottage", action: "teardown" }, {}),
    );
    assert.equal(rTeardown.action, "teardown");
    assert.equal(world.get("0,64,0"), undefined);
    assert.equal(world.get("3,65,0"), "minecraft:grass_block");
    assert.deepEqual(submittedJobs[3].removeEntities, ["00000000-0000-4000-8000-000000000003"]);

    // 9. Stateless one-shot regression check
    const rStateless = parseToolJson(
      await tool.handler(
        {
          script: `b.set(b.origin(), "oak_planks");`,
          anchor: [10, 64, 10],
          mode: "dryRun",
        },
        {},
      ),
    );
    assert.equal(rStateless.dryRun, true);
    assert.equal(rStateless.blocks, 1);
  } finally {
    if (prevEnv === undefined) delete process.env.MCP_MC_PROJECTS_DIR;
    else process.env.MCP_MC_PROJECTS_DIR = prevEnv;
    if (prevInline === undefined) delete process.env.MCP_MC_SANDBOX_INLINE;
    else process.env.MCP_MC_SANDBOX_INLINE = prevInline;
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
