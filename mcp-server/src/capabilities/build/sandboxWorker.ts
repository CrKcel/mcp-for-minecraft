import { parentPort, workerData } from "node:worker_threads";
import { runBuildScriptInline, type SandboxOptions } from "./sandboxCore.js";

const payload = workerData as { code: string; options: SandboxOptions };
try {
  const value = runBuildScriptInline(payload.code, payload.options);
  parentPort?.postMessage({ ok: true, value });
} catch (error) {
  const caught = error as Error;
  parentPort?.postMessage({
    ok: false,
    error: caught?.message ? String(caught.message) : String(error),
    stack: typeof caught?.stack === "string" ? caught.stack : null,
  });
}
