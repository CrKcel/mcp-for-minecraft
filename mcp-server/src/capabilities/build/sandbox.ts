import { Worker } from "node:worker_threads";
import {
  runBuildScriptInline,
  type PartSummary,
  type SandboxModule,
  type SandboxOptions,
  type SandboxResult,
  type SandboxStats,
} from "./sandboxCore.js";

export { runBuildScriptInline };
export type { PartSummary, SandboxModule, SandboxOptions, SandboxResult, SandboxStats };

interface WorkerReply {
  ok: boolean;
  value?: SandboxResult;
  error?: string;
  stack?: string | null;
}

function workerUrl(): URL {
  const file = import.meta.url.endsWith(".ts") ? "./sandboxWorker.ts" : "./sandboxWorker.js";
  return new URL(file, import.meta.url);
}

/** Keep only loader flags; test runners put many non-worker flags in execArgv. */
function workerExecArgv(): string[] {
  const args = process.execArgv;
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--import" || arg === "--loader" || arg === "--require") {
      out.push(arg);
      if (i + 1 < args.length) out.push(args[++i]);
    } else if (
      arg.startsWith("--import=") ||
      arg.startsWith("--loader=") ||
      arg.startsWith("--require=")
    ) {
      out.push(arg);
    }
  }
  return out;
}

/**
 * Runs a build script in a worker thread with a heap limit. The worker also
 * enforces the script timeout; this wrapper adds a hard timeout that also
 * covers DSL extraction/voxelization.
 */
export async function runBuildScript(
  code: string,
  options: SandboxOptions,
): Promise<SandboxResult> {
  if (process.env.MCP_MC_SANDBOX_INLINE === "1") {
    // Debug/test escape hatch only: the vm timeout cannot interrupt work done
    // in microtasks, so a script with an infinite microtask loop hangs this
    // process (the worker path below has the hard-kill timeout as a backstop).
    return runBuildScriptInline(code, options);
  }
  const maxOldMb = Number(process.env.MCP_MC_SANDBOX_MAX_MB ?? 768);
  const worker = new Worker(workerUrl(), {
    workerData: { code, options },
    execArgv: workerExecArgv(),
    resourceLimits: {
      maxOldGenerationSizeMb: Number.isFinite(maxOldMb) && maxOldMb > 0 ? maxOldMb : 768,
      maxYoungGenerationSizeMb: 128,
    },
  });
  return new Promise<SandboxResult>((resolve, reject) => {
    let settled = false;
    // The budget must cover the script timeout plus the worst-case extraction
    // timeout sandboxCore allows (30s at high maxOps) with margin, or a legal
    // long extraction gets killed as a worker timeout.
    const scriptTimeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : 5000;
    const hardTimeoutMs = scriptTimeoutMs + 30_000 + 5_000;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      void worker.terminate();
      reject(new Error(`sandbox worker timed out after ${hardTimeoutMs}ms`));
    }, hardTimeoutMs);

    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      action();
    };

    worker.once("message", (reply: WorkerReply) => {
      finish(() => {
        if (reply.ok && reply.value) {
          resolve(reply.value);
          return;
        }
        const error = new Error(reply.error ?? "sandbox worker failed");
        if (reply.stack) {
          error.stack = reply.stack;
        }
        reject(error);
      });
    });
    worker.once("error", (error) => {
      finish(() => reject(new Error(`sandbox worker failed: ${error.message}`)));
    });
    worker.once("exit", (code) => {
      finish(() => reject(new Error(`sandbox worker exited with code ${code}`)));
    });
  });
}
