import test from "node:test";
import assert from "node:assert/strict";
import type { ModClient } from "../src/core/modClient.js";
import { eventToolDefinitions } from "../src/capabilities/events/eventTools.js";
import type { WatchCondition, WatchOutcome } from "../src/core/bridge/events.js";

interface Recorded {
  payload: Record<string, unknown>;
  timeoutMs?: number;
}

function stubMod(options: {
  watchOutcome?: (condition: WatchCondition, options_: Record<string, unknown>) => Promise<WatchOutcome>;
  compatibilityError?: string | null;
} = {}) {
  const calls: Recorded[] = [];
  const mod = {
    compatibilityError: options.compatibilityError ?? null,
    async ensureConnected() {},
    async subscribeEvents(config: Record<string, unknown>) {
      calls.push({ payload: config });
      return { type: "eventsResult", op: "subscribe", streamId: "s1", seq: 0, cursor: "s1:0" };
    },
    async readEvents(query: Record<string, unknown>) {
      calls.push({ payload: query });
      return { events: [], nextCursor: "s1:0", continuous: true, gaps: [] };
    },
    async watchFor(condition: WatchCondition, options_: Record<string, unknown>) {
      calls.push({ payload: condition, timeoutMs: options_.timeoutMs as number });
      if (options.watchOutcome) {
        return options.watchOutcome(condition, options_);
      }
      return {
        status: "timeout",
        matched: false,
        nextCursor: "s1:0",
        hint: "no event",
      };
    },
  };
  return { mod: mod as unknown as ModClient, calls };
}

function toolNamed(mod: ModClient, name: string) {
  const tool = eventToolDefinitions(mod).find((entry) => entry.name === name);
  assert.ok(tool, `tool ${name} must be registered`);
  return tool;
}

test("event toolkit registers subscribe_events, read_events and watch_for", () => {
  const { mod } = stubMod();
  const definitions = eventToolDefinitions(mod);
  assert.deepEqual(
    definitions.map((tool) => tool.name),
    ["subscribe_events", "read_events", "watch_for"],
  );
  for (const tool of definitions) {
    assert.ok(tool.title && tool.summary && tool.description.length > 40, `${tool.name} needs docs`);
    assert.equal(tool.audience, undefined, `${tool.name} joins the shared build toolkit`);
  }
});

test("subscribe_events with no args forwards an empty config (defaults on the mod)", async () => {
  const { mod, calls } = stubMod();
  const result = await toolNamed(mod, "subscribe_events").handler({});
  assert.equal(result.isError, undefined);
  assert.deepEqual(calls[0].payload, {
    events: undefined,
    entityNear: undefined,
    blockRegions: undefined,
  });
});

test("subscribe_events forwards entity proximity and block regions", async () => {
  const { mod, calls } = stubMod();
  await toolNamed(mod, "subscribe_events").handler({
    events: ["chat", "entity_near"],
    entityNear: { radius: 24, hostile: true },
    blockRegions: [{ from: [0, 0, 0], to: [3, 3, 3] }],
  });
  assert.deepEqual(calls[0].payload.events, ["chat", "entity_near"]);
  assert.deepEqual(calls[0].payload.entityNear, { radius: 24, hostile: true });
  assert.deepEqual(calls[0].payload.blockRegions, [{ from: [0, 0, 0], to: [3, 3, 3] }]);
});

test("read_events forwards the cursor query", async () => {
  const { mod, calls } = stubMod();
  await toolNamed(mod, "read_events").handler({ since: "s1:5", types: ["hurt"], limit: 20 });
  assert.deepEqual(calls[0].payload, { since: "s1:5", types: ["hurt"], limit: 20 });
});

test("watch_for converts seconds to milliseconds and defaults to 30s", async () => {
  const { mod, calls } = stubMod();
  await toolNamed(mod, "watch_for").handler({ condition: { kind: "hurt" } });
  assert.equal(calls[0].timeoutMs, 30000);
  await toolNamed(mod, "watch_for").handler({
    condition: { kind: "hurt" },
    timeoutSeconds: 1.5,
  });
  assert.equal(calls[1].timeoutMs, 1500);
});

test("watch_for passes the cancel signal through", async () => {
  let signalSeen: AbortSignal | undefined;
  const { mod } = stubMod({
    watchOutcome: async () => ({
      status: "timeout",
      matched: false,
      nextCursor: null,
      hint: "x",
    }),
  });
  const original = mod.watchFor.bind(mod);
  (mod as unknown as { watchFor: typeof original }).watchFor = (condition, options) => {
    signalSeen = options.signal;
    return original(condition, options);
  };
  const controller = new AbortController();
  await toolNamed(mod, "watch_for").handler({ condition: { kind: "death" } }, { signal: controller.signal });
  assert.equal(signalSeen, controller.signal);
});

test("watch timeout is a normal (non-error) result", async () => {
  const { mod } = stubMod();
  const result = await toolNamed(mod, "watch_for").handler({ condition: { kind: "hurt" } });
  assert.equal(result.isError, undefined);
  const body = JSON.parse(result.content[0].text);
  assert.equal(body.status, "timeout");
});

test("watch matched returns the event", async () => {
  const { mod } = stubMod({
    watchOutcome: async () => ({
      status: "matched",
      event: {
        type: "event",
        streamId: "s1",
        seq: 3,
        ts: 1,
        tick: 3,
        event: "hurt",
        dimension: "minecraft:overworld",
        data: { amount: 2 },
        cursor: "s1:3",
      },
      elapsedMs: 120,
      nextCursor: "s1:3",
    }),
  });
  const result = await toolNamed(mod, "watch_for").handler({ condition: { kind: "hurt" } });
  assert.equal(result.isError, undefined);
  const body = JSON.parse(result.content[0].text);
  assert.equal(body.status, "matched");
  assert.equal(body.event.cursor, "s1:3");
});

test("watch errors (disconnect, cancel, stale cursor) become tool errors", async () => {
  const { mod } = stubMod({
    watchOutcome: async () => {
      throw new Error("connection to the game closed");
    },
  });
  const result = await toolNamed(mod, "watch_for").handler({ condition: { kind: "hurt" } });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /connection to the game closed/);
});

test("compatibility errors surface as tool errors", async () => {
  const { mod } = stubMod({ compatibilityError: "protocol mismatch" });
  const result = await toolNamed(mod, "read_events").handler({});
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /protocol mismatch/);
});
