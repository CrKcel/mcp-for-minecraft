import { readFileSync } from "node:fs";
import vm from "node:vm";
import { DSL_BOOTSTRAP } from "./dsl.js";
import type { Bounds, Op, Palette, PlayerState } from "./types.js";

let threeSource: string | null | undefined;

function getThreeSource(): string | null {
  if (threeSource !== undefined) {
    return threeSource;
  }
  try {
    threeSource = readFileSync(new URL("../vendor/three.iife.js", import.meta.url), "utf8");
  } catch {
    threeSource = null;
  }
  return threeSource;
}

export interface SandboxOptions {
  player: PlayerState;
  palette: Palette;
  anchor?: [number, number, number];
  timeoutMs?: number;
  maxOps?: number;
}

export interface SandboxStats {
  duplicateWrites: number;
  ops: number;
  maxOps: number;
}

export interface SandboxResult {
  ops: Op[];
  logs: string[];
  origin: [number, number, number];
  anchorApplied: boolean;
  bbox: Bounds | null;
  playerBlock: [number, number, number];
  stats: SandboxStats;
  error?: string;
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
  const paletteData = {
    mc: options.palette.mc,
    blocks: options.palette.blocks,
    allBlocks: options.palette.allBlocks ?? [],
  };
  const anchor = options.anchor ?? null;
  vm.runInContext(
    `globalThis.__player = ${JSON.stringify(player)};` +
      `globalThis.__palette = ${JSON.stringify(paletteData)};` +
      `globalThis.__anchor = ${JSON.stringify(anchor)};` +
      `globalThis.__maxOps = ${maxOps};`,
    context,
    { timeout: 5000 },
  );
  const three = getThreeSource();
  if (three) {
    vm.runInContext(three, context, { timeout: 5000, filename: "three.iife.js" });
  }
  vm.runInContext(DSL_BOOTSTRAP, context, { timeout: 5000 });

  let scriptError: string | null = null;
  try {
    vm.runInContext(code, context, { timeout, filename: "build.js" });
  } catch (error) {
    scriptError = (error as Error).message;
  }

  let json: string;
  try {
    json = vm.runInContext("__mcpExtract()", context, { timeout: 5000 }) as string;
  } catch (extractError) {
    if (scriptError) {
      throw new Error(scriptError);
    }
    throw extractError;
  }
  const parsed = JSON.parse(json) as SandboxResult;
  if (!Array.isArray(parsed.ops) || !Array.isArray(parsed.logs)) {
    throw new Error("sandbox returned malformed result");
  }
  if (!Array.isArray(parsed.origin) || parsed.origin.length !== 3) {
    throw new Error("sandbox returned a malformed origin");
  }
  if (!Array.isArray(parsed.playerBlock) || parsed.playerBlock.length !== 3) {
    throw new Error("sandbox returned a malformed player block position");
  }
  if (typeof parsed.anchorApplied !== "boolean") {
    throw new Error("sandbox returned a malformed anchor flag");
  }
  if (parsed.bbox !== null && (typeof parsed.bbox !== "object" || Array.isArray(parsed.bbox))) {
    throw new Error("sandbox returned a malformed bounding box");
  }
  if (
    !parsed.stats ||
    typeof parsed.stats !== "object" ||
    typeof parsed.stats.duplicateWrites !== "number" ||
    typeof parsed.stats.ops !== "number" ||
    typeof parsed.stats.maxOps !== "number"
  ) {
    throw new Error("sandbox returned malformed stats");
  }
  if (scriptError) {
    parsed.error = scriptError;
  }
  return parsed;
}
