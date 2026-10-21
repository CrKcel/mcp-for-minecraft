import vm from "node:vm";
import { DSL_BOOTSTRAP } from "./dsl.js";
import type { Op, Palette, PlayerState } from "./types.js";

export interface SandboxOptions {
  player: PlayerState;
  palette: Palette;
  timeoutMs?: number;
  maxOps?: number;
}

export interface SandboxResult {
  ops: Op[];
  logs: string[];
}

/**
 * Executes user JavaScript in an isolated context. The DSL itself is defined
 * inside that context, so user code never receives host-realm objects.
 */
export function runBuildScript(code: string, options: SandboxOptions): SandboxResult {
  const timeout = options.timeoutMs ?? 5000;
  const maxOps = options.maxOps ?? 500_000;
  const context = vm.createContext(Object.create(null), {
    codeGeneration: { strings: false, wasm: false },
    microtaskMode: "afterEvaluate",
  });

  const player = {
    x: options.player.x ?? 0,
    y: options.player.y ?? 0,
    z: options.player.z ?? 0,
    eyeY: options.player.eyeY ?? options.player.y ?? 0,
    yaw: options.player.yaw ?? 0,
    pitch: options.player.pitch ?? 0,
    dimension: options.player.dimension ?? "minecraft:overworld",
    creative: options.player.creative ?? false,
    opLevel: options.player.opLevel ?? 0,
    strategy: options.player.strategy ?? "none",
    reach: options.player.reach ?? 4.5,
  };
  const paletteData = { mc: options.palette.mc, blocks: options.palette.blocks };
  vm.runInContext(
    `globalThis.__player = ${JSON.stringify(player)};` +
      `globalThis.__palette = ${JSON.stringify(paletteData)};` +
      `globalThis.__maxOps = ${maxOps};`,
    context,
    { timeout: 5000 },
  );
  vm.runInContext(DSL_BOOTSTRAP, context, { timeout: 5000 });
  vm.runInContext(code, context, { timeout, filename: "build.js" });
  const json = vm.runInContext("__mcpExtract()", context, { timeout: 5000 }) as string;
  const parsed = JSON.parse(json) as SandboxResult;
  if (!Array.isArray(parsed.ops) || !Array.isArray(parsed.logs)) {
    throw new Error("sandbox returned malformed result");
  }
  return parsed;
}
