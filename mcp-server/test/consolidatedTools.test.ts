import test from "node:test";
import assert from "node:assert/strict";
import type { ModClient } from "../src/core/modClient.js";
import type { PlayerState } from "../src/core/protocol.js";
import { playerToolDefinitions } from "../src/capabilities/perception/playerTool.js";
import { queryToolDefinitions } from "../src/capabilities/perception/queryTools.js";
import { jobToolDefinitions } from "../src/capabilities/build/jobTools.js";

test("get_player_state attaches survival vitals in survival mode by default", async () => {
  const survivalCalls: Array<Record<string, unknown>> = [];
  const mod = {
    compatibilityError: null,
    async ensureConnected() {},
    async getPlayerState(): Promise<PlayerState> {
      return { inWorld: true, gameMode: "survival", x: 1, y: 64, z: 2 };
    },
    async survival(payload: Record<string, unknown>) {
      survivalCalls.push(payload);
      return { health: 20, food: 18 };
    },
  } as unknown as ModClient;

  const tool = playerToolDefinitions(mod).find((t) => t.name === "get_player_state")!;
  const result = await tool.handler({});
  assert.equal(result.isError, undefined);
  assert.equal(survivalCalls.length, 1);
  assert.deepEqual(survivalCalls[0], { op: "state" });
  const body = JSON.parse(result.content[0].text);
  assert.equal(body.gameMode, "survival");
  assert.deepEqual(body.survival, { health: 20, food: 18 });
});

test("get_player_state skips survival vitals in creative unless includeVitals is true", async () => {
  const survivalCalls: Array<Record<string, unknown>> = [];
  const mod = {
    compatibilityError: null,
    async ensureConnected() {},
    async getPlayerState(): Promise<PlayerState> {
      return { inWorld: true, gameMode: "creative", x: 0, y: 70, z: 0 };
    },
    async survival(payload: Record<string, unknown>) {
      survivalCalls.push(payload);
      return { health: 20 };
    },
  } as unknown as ModClient;

  const tool = playerToolDefinitions(mod).find((t) => t.name === "get_player_state")!;
  const plain = await tool.handler({});
  assert.equal(survivalCalls.length, 0);
  assert.equal(JSON.parse(plain.content[0].text).survival, undefined);

  const withVitals = await tool.handler({ includeVitals: true });
  assert.equal(survivalCalls.length, 1);
  assert.deepEqual(JSON.parse(withVitals.content[0].text).survival, { health: 20 });
});

test("query_entities dispatches to survival scan by default and worldQuery when from/to are set", async () => {
  const survivalCalls: Array<Record<string, unknown>> = [];
  const queryCalls: Array<Record<string, unknown>> = [];
  const mod = {
    compatibilityError: null,
    async ensureConnected() {},
    async getPlayerState(): Promise<PlayerState> {
      return { inWorld: true, gameMode: "creative" };
    },
    async survival(payload: Record<string, unknown>) {
      survivalCalls.push(payload);
      return { count: 1, entities: [] };
    },
    async worldQuery(payload: Record<string, unknown>) {
      queryCalls.push(payload);
      return { matched: 0, returned: 0, truncated: false, unloadedChunks: 0, entities: [] };
    },
  } as unknown as ModClient;

  const tool = queryToolDefinitions(mod).find((t) => t.name === "query_entities")!;
  await tool.handler({ radius: 24, type: "zombie", includePlayers: false });
  assert.deepEqual(survivalCalls[0], { op: "scan", radius: 24, type: "zombie", includePlayers: false });

  await tool.handler({ from: [0, 64, 0], to: [10, 70, 10], type: "minecraft:item_frame", includeNbt: true });
  assert.deepEqual(queryCalls[0], {
    kind: "entities",
    from: [0, 64, 0],
    to: [10, 70, 10],
    entityType: "minecraft:item_frame",
    includeNbt: true,
    limit: undefined,
  });

  const mismatch = await tool.handler({ from: [0, 64, 0] });
  assert.equal(mismatch.isError, true);
  assert.match(mismatch.content[0].text, /from.*to/);
});

test("manage_jobs dispatches history, undo, and cancel", async () => {
  const calls: Array<{ op: string; arg: unknown }> = [];
  const mod = {
    compatibilityError: null,
    async ensureConnected() {},
    async getPlayerState(): Promise<PlayerState> {
      return { inWorld: true, gameMode: "creative" };
    },
    async getJobHistory(limit: number) {
      calls.push({ op: "history", arg: limit });
      return { jobs: [], undoDepth: 0 };
    },
    async undo() {
      calls.push({ op: "undo", arg: true });
      return { restored: 10, skipped: 0, partial: false };
    },
    async cancel(jobId?: string) {
      calls.push({ op: "cancel", arg: jobId });
      return true;
    },
  } as unknown as ModClient;

  const tool = jobToolDefinitions(mod).find((t) => t.name === "manage_jobs")!;
  await tool.handler({ action: "history", limit: 5 });
  await tool.handler({ action: "undo", count: 2 });
  await tool.handler({ action: "cancel", jobId: "j1" });
  assert.deepEqual(calls, [
    { op: "history", arg: 5 },
    { op: "undo", arg: true },
    { op: "undo", arg: true },
    { op: "cancel", arg: "j1" },
  ]);
});
