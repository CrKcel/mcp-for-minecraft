import assert from "node:assert/strict";
import type { ModClient } from "../src/core/modClient.js";
import type { ToolDefinition } from "../src/shared/toolkit.js";

export interface Recorded {
  payload: Record<string, unknown>;
  timeoutMs: number;
}

/** Minimal ModClient stub recording survival payloads and timeouts. */
export function stubMod(
  reply: (payload: Record<string, unknown>) => unknown = () => ({ op: "ok", status: "ok", ok: true }),
) {
  const calls: Recorded[] = [];
  const mod = {
    compatibilityError: null as string | null,
    async ensureConnected() {},
    async survival(payload: Record<string, unknown>, timeoutMs = 30000) {
      calls.push({ payload, timeoutMs });
      return reply(payload);
    },
  };
  return { mod: mod as unknown as ModClient, calls };
}

export function toolNamed(definitions: ToolDefinition[], name: string): ToolDefinition {
  const tool = definitions.find((entry) => entry.name === name);
  assert.ok(tool, `tool ${name} must be registered`);
  return tool;
}
