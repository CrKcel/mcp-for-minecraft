import { readFileSync } from "node:fs";
import vm from "node:vm";
import { solveStates, type AutoStateStats } from "./stateSolver.js";
import { validateTerrainSample } from "./terrain.js";
import type { Bounds, DataOp, EntityOp, Op, Palette, PrefabData, WorldSample } from "../../core/domain.js";
import type { PlayerState } from "../../core/protocol.js";

let threeSource: string | null | undefined;

function getThreeSource(): string | null {
  if (threeSource !== undefined) {
    return threeSource;
  }
  try {
    threeSource = readFileSync(new URL("../../../vendor/three.iife.js", import.meta.url), "utf8");
  } catch {
    threeSource = null;
  }
  return threeSource;
}

/**
 * The guest DSL runtime, bundled by scripts/build-dsl.mjs from the ordered
 * fragments in src/dsl/ (byte-identical to the former single-string dsl.ts).
 */
let dslSource: string | null | undefined;

function getDslSource(): string | null {
  if (dslSource !== undefined) {
    return dslSource;
  }
  try {
    dslSource = readFileSync(new URL("../../../vendor/dsl.iife.js", import.meta.url), "utf8");
  } catch {
    dslSource = null;
  }
  return dslSource;
}

export interface PartSummary {
  blocks: number;
  nonAir: number;
  dataOps: number;
  entityOps: number;
  bbox: Bounds | null;
}

export interface SandboxModule {
  name: string;
  code: string;
}

export interface SandboxOptions {
  player: PlayerState;
  palette: Palette;
  anchor?: [number, number, number];
  world?: WorldSample | null;
  prefabs?: Record<string, PrefabData> | null;
  params?: Record<string, unknown> | null;
  prelude?: string;
  modules?: SandboxModule[];
  timeoutMs?: number;
  maxOps?: number;
  autoState?: boolean;
  repairBoundary?: boolean;
}

export interface SandboxStats {
  duplicateWrites: number;
  internalOverwrites: number;
  unchangedSkipped?: number;
  maskedSkips?: number;
  ops: number;
  maxOps: number;
  dataOps?: number;
  entityOps?: number;
}

export interface SandboxResult {
  ops: Op[];
  dataOps: DataOp[];
  entityOps: EntityOp[];
  logs: string[];
  origin: [number, number, number];
  anchorApplied: boolean;
  bbox: Bounds | null;
  playerBlock: [number, number, number];
  stats: SandboxStats;
  meta?: unknown;
  marks?: Record<string, unknown>;
  parts?: Record<string, PartSummary>;
  partOverwrites?: Record<string, number>;
  opPartMap?: { table: string[]; indices: number[] };
  autoState?: AutoStateStats;
  error?: string;
  errorLocation?: string;
  errorStack?: string;
}

/**
 * Executes user JavaScript in an isolated context. The DSL itself is defined
 * inside that context, so user code never receives host-realm objects.
 * This function is synchronous; production uses sandbox.ts, which runs it in a
 * worker thread with a heap limit.
 */
export function runBuildScriptInline(code: string, options: SandboxOptions): SandboxResult {
  // timeout 0 would disable the vm timeout entirely (V8 treats 0 as "no limit"),
  // so any non-positive value falls back to the default.
  const timeout = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : 5000;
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
  const world = options.world ?? null;
  const prefabs = options.prefabs ?? null;
  const params = options.params ?? {};
  if (world?.terrain) {
    validateTerrainSample(world.terrain);
  }
  vm.runInContext(
    `globalThis.__player = ${JSON.stringify(player)};` +
      `globalThis.__palette = ${JSON.stringify(paletteData)};` +
      `globalThis.__anchor = ${JSON.stringify(anchor)};` +
      `globalThis.__world = ${JSON.stringify(world)};` +
      `globalThis.__prefabs = ${JSON.stringify(prefabs)};` +
      `globalThis.__params = ${JSON.stringify(params)};` +
      `globalThis.__maxOps = ${maxOps};`,
    context,
    { timeout: 5000 },
  );
  const three = getThreeSource();
  if (three) {
    vm.runInContext(three, context, { timeout: 5000, filename: "three.iife.js" });
  }
  const dsl = getDslSource();
  if (!dsl) {
    throw new Error("vendor/dsl.iife.js is missing; run npm run build:dsl (part of build:vendor).");
  }
  vm.runInContext(dsl, context, { timeout: 5000, filename: "dsl.iife.js" });

  const errState: { error: string | null; stack: string | null; location: string | null } = {
    error: null,
    stack: null,
    location: null,
  };
  const deadline = Date.now() + timeout;
  const remainingTimeout = (): number => Math.max(1, deadline - Date.now());
  const captureError = (error: unknown, filename: string, lineOffset: number): void => {
    const caught = error as Error;
    errState.error = caught?.message ? String(caught.message) : String(error);
    errState.stack = typeof caught?.stack === "string" ? caught.stack : null;
    if (errState.stack) {
      const escaped = filename.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const match = errState.stack.match(new RegExp(`${escaped}:(\\d+):(\\d+)`));
      if (match) {
        const line = Math.max(1, Number(match[1]) - lineOffset);
        errState.location = `${filename}:${line}:${match[2]}`;
      }
    }
  };
  if (options.modules && options.modules.length > 0) {
    if (options.prelude && options.prelude.trim().length > 0) {
      try {
        vm.runInContext(options.prelude, context, { timeout: remainingTimeout(), filename: "prelude.js" });
      } catch (error) {
        captureError(error, "prelude.js", 0);
      }
    }
    if (!errState.error) {
      for (const mod of options.modules) {
        const filename = `module:${mod.name}.js`;
        try {
          vm.runInContext(`__mcpSetModule(${JSON.stringify(mod.name)});`, context, { timeout: 1000 });
          vm.runInContext(`{\n${mod.code}\n}`, context, { timeout: remainingTimeout(), filename });
        } catch (error) {
          captureError(error, filename, 1);
          break;
        }
      }
    }
  } else {
    try {
      vm.runInContext(code, context, { timeout, filename: "build.js" });
    } catch (error) {
      captureError(error, "build.js", 0);
    }
  }

  let json: string;
  try {
    const extractTimeout = Math.min(30000, Math.max(5000, Math.ceil(maxOps / 100000) * 1000));
    json = vm.runInContext("__mcpExtract()", context, { timeout: extractTimeout }) as string;
  } catch (extractError) {
    if (errState.error) {
      const error = new Error(errState.error);
      if (errState.stack) {
        error.stack = errState.stack;
      }
      throw error;
    }
    throw extractError;
  }
  const parsed = JSON.parse(json) as SandboxResult;
  if (!Array.isArray(parsed.ops) || !Array.isArray(parsed.logs)) {
    throw new Error("sandbox returned malformed result");
  }
  if (parsed.meta !== undefined && parsed.meta !== null && typeof parsed.meta !== "object") {
    throw new Error("sandbox returned malformed meta");
  }
  if (parsed.meta !== undefined && parsed.meta !== null) {
    const metaText = JSON.stringify(parsed.meta);
    if (metaText.length > 65_536) {
      throw new Error("sandbox meta is larger than 64 KB");
    }
  }
  if (parsed.dataOps === undefined) {
    parsed.dataOps = [];
  }
  if (parsed.entityOps === undefined) {
    parsed.entityOps = [];
  }
  if (!Array.isArray(parsed.dataOps) || !Array.isArray(parsed.entityOps)) {
    throw new Error("sandbox returned malformed decoration ops");
  }
  for (const data of parsed.dataOps) {
    if (
      !data ||
      typeof data !== "object" ||
      typeof data.x !== "number" ||
      typeof data.y !== "number" ||
      typeof data.z !== "number" ||
      typeof data.nbt !== "string"
    ) {
      throw new Error("sandbox returned a malformed block entity op");
    }
  }
  for (const entity of parsed.entityOps) {
    if (
      !entity ||
      typeof entity !== "object" ||
      typeof entity.type !== "string" ||
      typeof entity.x !== "number" ||
      typeof entity.y !== "number" ||
      typeof entity.z !== "number" ||
      typeof entity.nbt !== "string"
    ) {
      throw new Error("sandbox returned a malformed entity op");
    }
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
  if (typeof parsed.stats.internalOverwrites !== "number") {
    parsed.stats.internalOverwrites = 0;
  }
  parsed.autoState = solveStates(parsed.ops, {
    palette: options.palette,
    world: options.world,
    autoState: options.autoState,
    repairBoundary: options.repairBoundary,
    bbox: parsed.bbox,
  });
  if (errState.error) {
    parsed.error = errState.error;
    if (errState.location) {
      parsed.errorLocation = errState.location;
    }
    if (errState.stack) {
      parsed.errorStack = errState.stack.split("\n").slice(0, 8).join("\n");
    }
  }
  return parsed;
}
