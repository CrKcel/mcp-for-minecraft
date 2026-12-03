import test from "node:test";
import assert from "node:assert/strict";
import type { ModClient } from "../src/core/modClient.js";
import { chatToolDefinitions } from "../src/capabilities/chat/chatTools.js";

interface Recorded {
  payload: Record<string, unknown>;
}

function stubMod(options: {
  reply?: (payload: Record<string, unknown>) => unknown;
  compatibilityError?: string | null;
} = {}) {
  const calls: Recorded[] = [];
  const mod = {
    compatibilityError: options.compatibilityError ?? null,
    async ensureConnected() {},
    async sendChat(message: string, target?: string) {
      calls.push({ payload: { message, target } });
      return options.reply
        ? options.reply({ message, target })
        : { accepted: true, mode: target ? "private" : "public", ...(target ? { target } : {}) };
    },
    async readEvents(query: Record<string, unknown>) {
      calls.push({ payload: query });
      return options.reply ? options.reply(query) : { events: [], nextCursor: null };
    },
  };
  return { mod: mod as unknown as ModClient, calls };
}

function toolNamed(mod: ModClient, name: string) {
  const tool = chatToolDefinitions(mod).find((entry) => entry.name === name);
  assert.ok(tool, `tool ${name} must be registered`);
  return tool;
}

test("chat toolkit registers read_chat and send_chat", () => {
  const { mod } = stubMod();
  const definitions = chatToolDefinitions(mod);
  assert.deepEqual(definitions.map((tool) => tool.name), ["read_chat", "send_chat"]);
  for (const tool of definitions) {
    assert.ok(tool.title && tool.summary && tool.description.length > 40, `${tool.name} needs docs`);
    assert.equal(tool.audience, undefined, `${tool.name} joins the shared build toolkit`);
  }
});

test("read_chat reads chat only by default", async () => {
  const { mod, calls } = stubMod();
  const result = await toolNamed(mod, "read_chat").handler({ limit: 10 });
  assert.equal(result.isError, undefined);
  assert.deepEqual(calls[0].payload, { since: undefined, types: ["chat"], limit: 10 });
});

test("read_chat includes system messages on request", async () => {
  const { mod, calls } = stubMod();
  await toolNamed(mod, "read_chat").handler({ includeSystem: true, since: "s1:3" });
  assert.deepEqual(calls[0].payload, { since: "s1:3", types: ["chat", "system"], limit: undefined });
});

test("send_chat sends a public message", async () => {
  const { mod, calls } = stubMod();
  const result = await toolNamed(mod, "send_chat").handler({ message: "hello world" });
  assert.equal(result.isError, undefined);
  assert.deepEqual(calls[0].payload, { message: "hello world", target: undefined });
  const body = JSON.parse(result.content[0].text);
  assert.equal(body.accepted, true);
  assert.equal(body.mode, "public");
  assert.match(body.note, /delivery is not guaranteed/);
});

test("send_chat sends a private message with target", async () => {
  const { mod, calls } = stubMod();
  const result = await toolNamed(mod, "send_chat").handler({ message: "psst", target: "Alice" });
  assert.equal(result.isError, undefined);
  assert.deepEqual(calls[0].payload, { message: "psst", target: "Alice" });
  assert.equal(JSON.parse(result.content[0].text).mode, "private");
});

test("send_chat rejects commands, blanks and newlines", async () => {
  const { mod } = stubMod();
  const tool = toolNamed(mod, "send_chat");
  assert.match((await tool.handler({ message: "/give @s stone" })).content[0].text, /run_command/);
  assert.match((await tool.handler({ message: "   " })).content[0].text, /empty/);
  assert.match((await tool.handler({ message: "a\nb" })).content[0].text, /single line/);
});

test("compatibility errors surface as tool errors", async () => {
  const { mod } = stubMod({ compatibilityError: "protocol mismatch" });
  const result = await toolNamed(mod, "send_chat").handler({ message: "hi" });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /protocol mismatch/);
});
