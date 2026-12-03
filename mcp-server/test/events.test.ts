import test from "node:test";
import assert from "node:assert/strict";
import type { BridgeConnection } from "../src/core/bridge/connection.js";
import {
  EventHub,
  compileCondition,
  type EventRecord,
} from "../src/core/bridge/events.js";

type Push = (message: Record<string, any>) => void;

function fakeConnection(options: {
  reply?: (payload: Record<string, any>) => unknown;
  failRequests?: boolean;
} = {}) {
  const eventListeners = new Set<Push>();
  const disconnectListeners = new Set<() => void>();
  const reconnectListeners = new Set<() => void>();
  const requests: Array<Record<string, any>> = [];
  const connection = {
    onEvent(listener: Push) {
      eventListeners.add(listener);
      return () => eventListeners.delete(listener);
    },
    onDisconnect(listener: () => void) {
      disconnectListeners.add(listener);
      return () => disconnectListeners.delete(listener);
    },
    onReconnect(listener: () => void) {
      reconnectListeners.add(listener);
      return () => reconnectListeners.delete(listener);
    },
    async request(payload: Record<string, any>) {
      requests.push(payload);
      if (options.failRequests) {
        throw new Error("mod unreachable");
      }
      return options.reply ? options.reply(payload) : subscribeReply(payload);
    },
  };
  return {
    connection: connection as unknown as BridgeConnection,
    requests,
    push: (message: Record<string, any>) => {
      for (const listener of eventListeners) {
        listener(message);
      }
    },
    disconnect: () => {
      for (const listener of disconnectListeners) {
        listener();
      }
    },
    reconnect: () => {
      for (const listener of reconnectListeners) {
        listener();
      }
    },
  };
}

function subscribeReply(payload: Record<string, any>) {
  return {
    type: "eventsResult",
    op: payload.op,
    streamId: "s1",
    seq: 0,
    cursor: "s1:0",
    inWorld: true,
    dimension: "minecraft:overworld",
    subscription: {
      events: payload.events ?? [],
      entityNear: payload.entityNear ?? null,
      blockRegions: payload.blockRegions ?? [],
    },
    blockStatus: [],
  };
}

function eventMessage(
  seq: number,
  event: string,
  data: Record<string, any> = {},
  streamId = "s1",
) {
  return {
    type: "event",
    streamId,
    seq,
    ts: 1000 + seq,
    tick: seq * 10,
    event,
    dimension: "minecraft:overworld",
    data,
  };
}

function record(seq: number, event: string, data: Record<string, any> = {}): EventRecord {
  return {
    type: "event",
    streamId: "s1",
    seq,
    ts: 1000 + seq,
    tick: seq,
    event: event as EventRecord["event"],
    dimension: "minecraft:overworld",
    data,
    cursor: `s1:${seq}`,
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Buffer and cursor reads
// ---------------------------------------------------------------------------

test("read on an empty hub returns an empty chronological result", () => {
  const { connection } = fakeConnection();
  const hub = new EventHub(connection);
  const result = hub.read({});
  assert.deepEqual(result.events, []);
  assert.equal(result.nextCursor, null);
  assert.equal(result.continuous, true);
});

test("read without since returns the newest matching events in order", () => {
  const { connection, push } = fakeConnection();
  const hub = new EventHub(connection);
  push(eventMessage(1, "chat", { text: "a" }));
  push(eventMessage(2, "hurt", { amount: 2 }));
  push(eventMessage(3, "chat", { text: "b" }));
  const result = hub.read({ types: ["chat"] });
  assert.deepEqual(result.events.map((event) => event.data.text), ["a", "b"]);
  assert.equal(result.nextCursor, "s1:3");
  assert.equal(result.hasMore, false);
});

test("since is exclusive and nextCursor skips filtered events", () => {
  const { connection, push } = fakeConnection();
  const hub = new EventHub(connection);
  push(eventMessage(1, "hurt"));
  push(eventMessage(2, "chat", { text: "a" }));
  push(eventMessage(3, "system", { text: "s" }));
  push(eventMessage(4, "chat", { text: "b" }));
  const first = hub.read({ types: ["chat"], since: "s1:0", limit: 1 });
  assert.deepEqual(first.events.map((event) => event.cursor), ["s1:2"]);
  assert.equal(first.hasMore, true);
  const second = hub.read({ types: ["chat"], since: first.nextCursor ?? undefined });
  assert.deepEqual(second.events.map((event) => event.cursor), ["s1:4"]);
  assert.equal(second.hasMore, false);
  // The watermark advanced past the unmatched system event.
  assert.equal(second.nextCursor, "s1:4");
});

test("limit and hasMore", () => {
  const { connection, push } = fakeConnection();
  const hub = new EventHub(connection);
  for (let seq = 1; seq <= 5; seq++) {
    push(eventMessage(seq, "chat", { text: `m${seq}` }));
  }
  const page = hub.read({ since: "s1:0", limit: 2 });
  assert.equal(page.events.length, 2);
  assert.equal(page.hasMore, true);
  const tail = hub.read({ since: "s1:4" });
  assert.deepEqual(tail.events.map((event) => event.seq), [5]);
  assert.equal(tail.hasMore, false);
});

test("invalid cursor is rejected", () => {
  const { connection } = fakeConnection();
  const hub = new EventHub(connection);
  assert.throws(() => hub.read({ since: "nonsense" }), /invalid cursor/);
});

test("a new stream id reports streamReset for old cursors", () => {
  const { connection, push } = fakeConnection();
  const hub = new EventHub(connection);
  push(eventMessage(1, "chat", {}, "s1"));
  push(eventMessage(2, "chat", {}, "s1"));
  push(eventMessage(1, "chat", {}, "s2"));
  const result = hub.read({ since: "s1:2" });
  assert.equal(result.streamReset, true);
  assert.equal(result.continuous, false);
});

test("sequence gaps mark the read as discontinuous", () => {
  const { connection, push } = fakeConnection();
  const hub = new EventHub(connection);
  push(eventMessage(1, "chat"));
  push(eventMessage(2, "chat"));
  push(eventMessage(5, "chat"));
  const result = hub.read({ since: "s1:2" });
  assert.equal(result.continuous, false);
  assert.equal(result.gaps.length, 1);
  assert.equal(result.gaps[0].missing, 2);
});

test("duplicate and out-of-order seqs are ignored", () => {
  const { connection, push } = fakeConnection();
  const hub = new EventHub(connection);
  push(eventMessage(2, "chat", { text: "first" }));
  push(eventMessage(2, "chat", { text: "dup" }));
  push(eventMessage(1, "chat", { text: "old" }));
  const result = hub.read({});
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].data.text, "first");
  assert.equal(result.gaps.length, 0);
});

test("buffer overflow drops the oldest events and reports a gap", () => {
  const { connection, push } = fakeConnection();
  const hub = new EventHub(connection);
  for (let seq = 1; seq <= 1005; seq++) {
    push(eventMessage(seq, "chat", { text: `m${seq}` }));
  }
  const result = hub.read({ since: "s1:1", limit: 5 });
  assert.equal(result.continuous, false);
  assert.equal(result.buffer.size, 1000);
  assert.ok(result.gaps.length >= 1);
  assert.equal(result.events.length, 5);
  assert.deepEqual(result.events.map((event) => event.seq), [6, 7, 8, 9, 10]);
});

// ---------------------------------------------------------------------------
// watch_for
// ---------------------------------------------------------------------------

test("watch resolves on the first matching future event", async () => {
  const { connection, push } = fakeConnection();
  const hub = new EventHub(connection);
  push(eventMessage(1, "chat", { text: "before" }));
  const pending = hub.watch({ kind: "hurt" }, { timeoutMs: 500 });
  push(eventMessage(2, "chat", { text: "ignored" }));
  push(eventMessage(3, "hurt", { amount: 3 }));
  const outcome = await pending;
  assert.equal(outcome.status, "matched");
  if (outcome.status === "matched") {
    assert.equal(outcome.event.data.amount, 3);
    assert.equal(outcome.nextCursor, "s1:3");
  }
});

test("watch only considers future events by default", async () => {
  const { connection, push } = fakeConnection();
  const hub = new EventHub(connection);
  push(eventMessage(1, "hurt", { amount: 5 }));
  const outcome = await hub.watch({ kind: "hurt" }, { timeoutMs: 30 });
  assert.equal(outcome.status, "timeout");
});

test("watch with since replays buffered history immediately", async () => {
  const { connection, push } = fakeConnection();
  const hub = new EventHub(connection);
  push(eventMessage(1, "chat", { content: "hello there" }));
  const outcome = await hub.watch(
    { kind: "chat", substring: "hello" },
    { timeoutMs: 500, since: "s1:0" },
  );
  assert.equal(outcome.status, "matched");
  assert.equal(outcome.status === "matched" && outcome.event.cursor, "s1:1");
});

test("stale since cursors are rejected before waiting", async () => {
  const { connection } = fakeConnection();
  const hub = new EventHub(connection);
  await assert.rejects(
    hub.watch({ kind: "hurt" }, { timeoutMs: 100, since: "other:5" }),
    /stale cursor/,
  );
});

test("timeout is a normal result and late events only land in the buffer", async () => {
  const { connection, push } = fakeConnection();
  const hub = new EventHub(connection);
  const outcome = await hub.watch({ kind: "hurt" }, { timeoutMs: 20 });
  assert.equal(outcome.status, "timeout");
  push(eventMessage(1, "hurt"));
  assert.equal(hub.read({}).events.length, 1);
});

test("multiple watchers share one event", async () => {
  const { connection, push } = fakeConnection();
  const hub = new EventHub(connection);
  const first = hub.watch({ kind: "hurt" }, { timeoutMs: 500 });
  const second = hub.watch({ kind: "hurt" }, { timeoutMs: 500 });
  push(eventMessage(1, "hurt"));
  assert.equal((await first).status, "matched");
  assert.equal((await second).status, "matched");
});

test("AbortSignal cancels a pending watch", async () => {
  const { connection } = fakeConnection();
  const hub = new EventHub(connection);
  const controller = new AbortController();
  const pending = hub.watch({ kind: "hurt" }, { timeoutMs: 500, signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, /cancelled/);
});

test("pre-aborted signals fail immediately", async () => {
  const { connection } = fakeConnection();
  const hub = new EventHub(connection);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    hub.watch({ kind: "hurt" }, { timeoutMs: 500, signal: controller.signal }),
    /cancelled/,
  );
});

test("disconnect rejects pending watchers and reconnect restores the subscription", async () => {
  const { connection, requests, disconnect, reconnect } = fakeConnection();
  const hub = new EventHub(connection);
  await hub.subscribeEvents({ events: ["hurt"] });
  assert.equal(requests.length, 1);
  const pending = hub.watch({ kind: "hurt" }, { timeoutMs: 500 });
  disconnect();
  await assert.rejects(pending, /connection to the game closed/);
  reconnect();
  await sleep(10);
  assert.ok(requests.length >= 2, "reconnect re-applies the desired subscription");
});

test("world_leave ends pending watches", async () => {
  const { connection, push } = fakeConnection();
  const hub = new EventHub(connection);
  const pending = hub.watch({ kind: "hurt" }, { timeoutMs: 500 });
  push(eventMessage(1, "world_leave", { reason: "disconnect" }));
  await assert.rejects(pending, /left the world/);
});

test("subscription RPC failure cleans up the waiter", async () => {
  const { connection } = fakeConnection({ failRequests: true });
  const hub = new EventHub(connection);
  await assert.rejects(hub.watch({ kind: "hurt" }, { timeoutMs: 500 }), /mod unreachable/);
});

test("concurrent watches merge their collection needs", async () => {
  const { connection, requests } = fakeConnection();
  const hub = new EventHub(connection);
  await hub.subscribeEvents({ events: [] });
  requests.length = 0;
  const first = hub.watch({ kind: "chat", substring: "hi" }, { timeoutMs: 30 });
  const second = hub.watch(
    { kind: "entity_near", hostile: true },
    { timeoutMs: 30 },
  );
  await Promise.all([first, second]);
  assert.ok(requests.length >= 1);
  const finalConfig = requests[requests.length - 1];
  assert.ok(finalConfig.events.includes("chat"));
  assert.ok(finalConfig.events.includes("entity_near"));
  assert.equal(finalConfig.entityNear.hostile, true);
});

test("watch timeout leaves the merged subscription applied", async () => {
  const { connection, requests } = fakeConnection();
  const hub = new EventHub(connection);
  await hub.subscribeEvents({ events: [] });
  requests.length = 0;
  await hub.watch({ kind: "block_change", from: [0, 0, 0], to: [1, 1, 1] }, { timeoutMs: 20 });
  const last = requests[requests.length - 1];
  assert.ok(last.events.includes("block_change"));
  assert.equal(last.blockRegions.length, 1);
});

test("too many concurrent watchers are rejected", async () => {
  const { connection } = fakeConnection();
  const hub = new EventHub(connection);
  const pending: Array<Promise<unknown>> = [];
  for (let i = 0; i < 64; i++) {
    pending.push(hub.watch({ kind: "hurt" }, { timeoutMs: 500 }));
  }
  await assert.rejects(hub.watch({ kind: "hurt" }, { timeoutMs: 500 }), /too many concurrent watchers/);
  hub.stop();
  await Promise.all(pending.map((promise) => promise.catch(() => undefined)));
});

// ---------------------------------------------------------------------------
// Condition matching
// ---------------------------------------------------------------------------

test("chat conditions match content/substring/regex/sender", () => {
  const chat = record(1, "chat", {
    text: "[Alice] Hello World",
    content: "Hello World",
    sender: { name: "Alice", uuid: "u1" },
  });
  assert.equal(compileCondition({ kind: "chat", substring: "world", ignoreCase: true })(chat), true);
  assert.equal(compileCondition({ kind: "chat", substring: "World" })(chat), true);
  assert.equal(compileCondition({ kind: "chat", substring: "bye" })(chat), false);
  assert.equal(compileCondition({ kind: "chat", regex: "^Hello" })(chat), true);
  assert.equal(compileCondition({ kind: "chat", regex: "^hello" })(chat), false);
  assert.equal(compileCondition({ kind: "chat", regex: "^hello", ignoreCase: true })(chat), true);
  assert.equal(compileCondition({ kind: "chat", substring: "Hello", sender: "alice" })(chat), true);
  assert.equal(compileCondition({ kind: "chat", substring: "Hello", sender: "Bob" })(chat), false);
  assert.equal(compileCondition({ kind: "chat", substring: "Hello" })(record(2, "system", { text: "Hello" })), false);
});

test("chat condition validates substring/regex exclusivity and regex syntax", () => {
  assert.throws(() => compileCondition({ kind: "chat" }), /exactly one/);
  assert.throws(
    () => compileCondition({ kind: "chat", substring: "a", regex: "b" }),
    /exactly one/,
  );
  assert.throws(() => compileCondition({ kind: "chat", regex: "(" }), SyntaxError);
});

test("health_below uses a strict threshold", () => {
  const matcher = compileCondition({ kind: "health_below", threshold: 10 });
  assert.equal(matcher(record(1, "health", { health: 9.99 })), true);
  assert.equal(matcher(record(2, "health", { health: 10 })), false);
  assert.equal(matcher(record(3, "health", { health: 0 })), true);
  assert.equal(matcher(record(4, "hurt", { health: 10 })), false);
});

test("entity_near filters by type, hostility and radius", () => {
  const zombie = record(1, "entity_near", {
    type: "minecraft:zombie",
    name: "Zombie",
    hostile: true,
    distance: 5,
  });
  assert.equal(compileCondition({ kind: "entity_near" })(zombie), true);
  assert.equal(compileCondition({ kind: "entity_near", entityType: "zombie" })(zombie), true);
  assert.equal(compileCondition({ kind: "entity_near", entityType: "creeper" })(zombie), false);
  assert.equal(compileCondition({ kind: "entity_near", hostile: true })(zombie), true);
  assert.equal(compileCondition({ kind: "entity_near", hostile: false })(zombie), false);
  assert.equal(compileCondition({ kind: "entity_near", radius: 4 })(zombie), false);
  assert.equal(compileCondition({ kind: "entity_near", radius: 6 })(zombie), true);
});

test("player conditions compare names case-insensitively", () => {
  const join = record(1, "player_join", { name: "Alice", uuid: "u1" });
  assert.equal(compileCondition({ kind: "player_join", name: "alice" })(join), true);
  assert.equal(compileCondition({ kind: "player_join", name: "Bob" })(join), false);
  assert.equal(compileCondition({ kind: "player_leave", name: "alice" })(join), false);
});

test("block_change conditions ignore resets and require the same region", () => {
  const change = record(1, "block_change", {
    regionId: "region1",
    from: [0, 0, 0],
    to: [2, 2, 2],
    changeCount: 3,
    changes: [],
    truncated: false,
    reset: false,
  });
  const matcher = compileCondition({ kind: "block_change", from: [2, 2, 2], to: [0, 0, 0] });
  assert.equal(matcher(change), true);
  assert.equal(
    compileCondition({ kind: "block_change", from: [0, 0, 0], to: [9, 9, 9] })(change),
    false,
  );
  const reset = record(2, "block_change", {
    regionId: "region1",
    from: [0, 0, 0],
    to: [2, 2, 2],
    changeCount: 0,
    changes: [],
    truncated: false,
    reset: true,
  });
  assert.equal(matcher(reset), false);
});
