import test from "node:test";
import assert from "node:assert/strict";
import { BridgeConnection } from "../src/core/bridge/connection.js";

test("dispatchMessage routes event pushes to every registered listener", () => {
  const connection = new BridgeConnection();
  const first: Record<string, any>[] = [];
  const second: Record<string, any>[] = [];
  connection.onEvent((message) => first.push(message));
  connection.onEvent((message) => second.push(message));
  const message = { type: "event", streamId: "s1", seq: 1, event: "chat", data: { text: "hi" } };
  connection.dispatchMessage(message);
  assert.deepEqual(first, [message]);
  assert.deepEqual(second, [message]);
});

test("a failing event listener does not starve the others", () => {
  const connection = new BridgeConnection();
  const seen: Record<string, any>[] = [];
  connection.onEvent(() => {
    throw new Error("boom");
  });
  connection.onEvent((message) => seen.push(message));
  assert.doesNotThrow(() => {
    connection.dispatchMessage({ type: "event", streamId: "s1", seq: 2, event: "chat", data: {} });
  });
  assert.equal(seen.length, 1);
});

test("onEvent returns an unsubscribe function", () => {
  const connection = new BridgeConnection();
  const seen: Record<string, any>[] = [];
  const unsubscribe = connection.onEvent((message) => seen.push(message));
  unsubscribe();
  connection.dispatchMessage({ type: "event", streamId: "s1", seq: 1, event: "chat", data: {} });
  assert.equal(seen.length, 0);
});

test("job lifecycle messages still go to the delegate, not the event listeners", () => {
  const connection = new BridgeConnection();
  const events: Record<string, any>[] = [];
  const jobs: Record<string, any>[] = [];
  connection.onEvent((message) => events.push(message));
  connection.setDelegate({
    handleMessage: (message) => jobs.push(message),
    handleError: () => false,
    rejectAll: () => {},
  });
  connection.dispatchMessage({ type: "progress", jobId: "j1", done: 1, total: 2 });
  assert.equal(jobs.length, 1);
  assert.equal(events.length, 0);
});
