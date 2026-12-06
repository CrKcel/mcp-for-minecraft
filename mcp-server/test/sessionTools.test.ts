import test from "node:test";
import assert from "node:assert/strict";
import type { ModClient } from "../src/core/modClient.js";
import type { PlayerState } from "../src/core/protocol.js";
import { sessionToolDefinitions, sessionWaitConfig } from "../src/capabilities/session/sessionTools.js";

interface Recorded {
  payload: Record<string, unknown>;
  timeoutMs: number;
}

function stubMod(options: {
  reply?: (payload: Record<string, unknown>) => unknown;
  player?: () => PlayerState;
} = {}) {
  const calls: Recorded[] = [];
  const mod = {
    compatibilityError: null as string | null,
    async ensureConnected() {},
    async session(payload: Record<string, unknown>, timeoutMs = 30000) {
      calls.push({ payload, timeoutMs });
      return options.reply ? options.reply(payload) : { op: payload.op, accepted: true };
    },
    async getPlayerState() {
      return options.player ? options.player() : ({ inWorld: true, gameMode: "creative" } as PlayerState);
    },
  };
  return { mod: mod as unknown as ModClient, calls };
}

function toolNamed(mod: ModClient, name: string) {
  const tool = sessionToolDefinitions(mod).find((entry) => entry.name === name);
  assert.ok(tool, `tool ${name} must be registered`);
  return tool;
}

test("session toolkit registers two tools: manage_session (menu) plus leave_world", () => {
  const { mod } = stubMod();
  const definitions = sessionToolDefinitions(mod);
  assert.deepEqual(
    definitions.map((tool) => tool.name),
    ["manage_session", "leave_world"],
  );
  for (const tool of definitions) {
    assert.ok(tool.title && tool.summary && tool.description.length > 40, `${tool.name} needs docs`);
  }
  for (const tool of definitions) {
    const expected = tool.name === "leave_world" ? undefined : "menu";
    assert.equal(tool.audience, expected, `${tool.name} audience`);
  }
});

test("manage_session list requests the save list and returns it verbatim", async () => {
  const { mod, calls } = stubMod({
    reply: () => ({
      op: "listSaves",
      accepted: true,
      count: 1,
      saves: [{ levelId: "w1", name: "My World", gameMode: "creative", disabled: false }],
    }),
  });
  const result = await toolNamed(mod, "manage_session").handler({ action: "list" });
  assert.equal(result.isError, undefined);
  assert.deepEqual(calls[0].payload, { op: "listSaves" });
  assert.match(result.content[0].text, /"levelId": "w1"/);
});

test("manage_session create forwards the creation options and reports a completed join", async () => {
  const { mod, calls } = stubMod({
    reply: (payload) => ({ op: payload.op, accepted: true, levelId: "test_world" }),
    player: () => ({ inWorld: true, gameMode: "creative", singleplayer: true } as PlayerState),
  });
  const result = await toolNamed(mod, "manage_session").handler({
    action: "create",
    name: "Test World",
    worldType: "flat",
    gameType: "survival",
    seed: "abc",
    allowCommands: false,
  });
  assert.equal(result.isError, undefined);
  assert.deepEqual(calls[0].payload, {
    op: "createWorld",
    name: "Test World",
    worldType: "flat",
    gameType: "survival",
    seed: "abc",
    allowCommands: false,
  });
  const body = JSON.parse(result.content[0].text);
  assert.equal(body.joined, true);
  assert.equal(body.levelId, "test_world");
  assert.equal(body.player.gameMode, "creative");
});

test("manage_session create reports joined:false with a hint when the world never loads", async () => {
  const { mod } = stubMod({
    player: () => ({ inWorld: false } as PlayerState),
  });
  const savedWait = { ...sessionWaitConfig };
  sessionWaitConfig.joinWaitMs = 20;
  sessionWaitConfig.pollIntervalMs = 5;
  try {
    const result = await toolNamed(mod, "manage_session").handler({ action: "create", name: "Stuck" });
    assert.equal(result.isError, undefined, "a timeout is a report, not a tool error");
    const body = JSON.parse(result.content[0].text);
    assert.equal(body.joined, false);
    assert.match(body.hint, /get_status/);
  } finally {
    Object.assign(sessionWaitConfig, savedWait);
  }
});

test("manage_session open resolves a display name through the save list", async () => {
  const { mod, calls } = stubMod({
    reply: (payload) =>
      payload.op === "listSaves"
        ? {
            op: "listSaves",
            accepted: true,
            count: 2,
            saves: [
              { levelId: "other", name: "Somewhere Else", disabled: false },
              { levelId: "w1", name: "My World", disabled: false },
            ],
          }
        : { op: payload.op, accepted: true, levelId: payload.levelId },
  });
  const result = await toolNamed(mod, "manage_session").handler({ action: "open", name: "my world" });
  assert.equal(result.isError, undefined);
  assert.deepEqual(calls[1].payload, { op: "openSave", levelId: "w1" });
  assert.match(result.content[0].text, /"joined": true/);
});

test("manage_session open skips disabled saves and errors when no save matches", async () => {
  const { mod } = stubMod({
    reply: () => ({
      op: "listSaves",
      accepted: true,
      count: 1,
      saves: [{ levelId: "broken", name: "My World", disabled: true }],
    }),
  });
  const result = await toolNamed(mod, "manage_session").handler({ action: "open", name: "My World" });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /broken/);
});

test("manage_session connect forwards address and name and waits for the join", async () => {
  const { mod, calls } = stubMod({
    reply: (payload) => ({ op: payload.op, accepted: true, address: payload.address }),
    player: () => ({ inWorld: true, gameMode: "survival", singleplayer: false } as PlayerState),
  });
  const result = await toolNamed(mod, "manage_session").handler({
    action: "connect",
    address: "play.example.net",
    name: "Example",
  });
  assert.equal(result.isError, undefined);
  assert.deepEqual(calls[0].payload, {
    op: "connectServer",
    address: "play.example.net",
    name: "Example",
  });
  const body = JSON.parse(result.content[0].text);
  assert.equal(body.joined, true);
  assert.equal(body.player.singleplayer, false);
});

test("leave_world sends the op and waits until the client is out of the world", async () => {
  const { mod, calls } = stubMod({
    player: () => ({ inWorld: false } as PlayerState),
  });
  const result = await toolNamed(mod, "leave_world").handler({});
  assert.equal(result.isError, undefined);
  assert.deepEqual(calls[0].payload, { op: "leaveWorld" });
  const body = JSON.parse(result.content[0].text);
  assert.equal(body.left, true);
  assert.match(body.hint, /manage_session/);
});

test("mod errors (in_world and friends) surface as tool errors", async () => {
  const { mod } = stubMod();
  (mod as unknown as { session: () => Promise<never> }).session = async () => {
    throw new Error("a world is already loaded; call the session op leaveWorld first (in_world)");
  };
  const result = await toolNamed(mod, "manage_session").handler({ action: "create", name: "X" });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /leaveWorld/);
});
