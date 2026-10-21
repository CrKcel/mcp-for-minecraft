import WebSocket from "ws";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { JobResult, Op, Palette, PlayerState } from "./types.js";

interface PendingRequest {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface JobState {
  resolve?: (result: JobResult) => void;
  reject?: (error: Error) => void;
  done: number;
  total: number;
  strategy?: string;
}

interface UndoWaiter {
  resolve: (value: { restored: number; skipped: number; note?: string }) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

const CHUNK_SIZE = 4000;
const PALETTE_TTL_MS = 10 * 60 * 1000;

export class ModClient {
  private ws: WebSocket | null = null;
  private connecting: Promise<void> | null = null;
  private ready = false;
  private helloInfo: Record<string, unknown> | null = null;
  private requestSeq = 0;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly jobs = new Map<string, JobState>();
  private undoWaiter: UndoWaiter | null = null;
  private paletteCache: { palette: Palette; at: number } | null = null;
  private lastError: string | null = null;

  get connected(): boolean {
    return this.ready && this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  get info(): Record<string, unknown> | null {
    return this.helloInfo;
  }

  get error(): string | null {
    return this.lastError;
  }

  async ensureConnected(): Promise<void> {
    if (this.connected) {
      return;
    }
    if (!this.connecting) {
      this.connecting = this.connectInternal().finally(() => {
        this.connecting = null;
      });
    }
    await this.connecting;
  }

  private connectInternal(): Promise<void> {
    const port = Number(process.env.MCP_MC_PORT ?? 25585);
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const finishOk = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve();
        }
      };
      const finishErr = (error: Error) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(error);
        }
      };
      const timer = setTimeout(() => {
        try {
          ws.terminate();
        } catch {
          // ignore
        }
        finishErr(new Error("timed out connecting to mcp-for-minecraft (is Minecraft running with the mod?)"));
      }, 5000);
      const ws = new WebSocket(`ws://127.0.0.1:${port}`, { handshakeTimeout: 4000 });
      ws.on("open", () => {
        this.ws = ws;
        let token: string;
        try {
          token = readToken();
        } catch (error) {
          finishErr(error as Error);
          ws.close();
          return;
        }
        ws.send(JSON.stringify({ type: "hello", token, client: "mcp-for-minecraft-server" }));
      });
      ws.on("message", (data) => this.onMessage(data.toString(), finishOk));
      ws.on("error", (error) => {
        this.lastError = error.message;
        finishErr(new Error(`could not connect to the game: ${error.message}`));
      });
      ws.on("close", () => {
        if (this.ws === ws) {
          this.ws = null;
          this.ready = false;
          this.helloInfo = null;
        }
        this.rejectAll("connection to the game closed");
        finishErr(new Error("connection closed before handshake"));
      });
    });
  }

  private onMessage(raw: string, handshakeResolve?: () => void): void {
    let message: any;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    switch (message.type) {
      case "helloAck":
        this.ready = true;
        this.helloInfo = message;
        handshakeResolve?.();
        return;
      case "jobAccepted": {
        const job = this.jobs.get(message.jobId);
        if (job) {
          job.total = message.total ?? job.total;
          job.strategy = message.strategy;
        }
        return;
      }
      case "progress": {
        const job = this.jobs.get(message.jobId);
        if (job) {
          job.done = message.done;
          job.total = message.total;
        }
        return;
      }
      case "jobDone": {
        const job = this.jobs.get(message.jobId);
        if (job) {
          this.jobs.delete(message.jobId);
          job.resolve?.({
            status: "done",
            jobId: message.jobId,
            strategy: job.strategy,
            total: job.total,
            placed: message.placed,
            skipped: message.skipped,
            millis: message.millis,
            undoAvailable: message.undoAvailable,
            note: message.note,
          });
        }
        return;
      }
      case "jobError": {
        const job = this.jobs.get(message.jobId);
        if (job) {
          this.jobs.delete(message.jobId);
          job.reject?.(new Error(message.message));
        }
        return;
      }
      case "undoDone": {
        const waiter = this.undoWaiter;
        this.undoWaiter = null;
        if (waiter) {
          clearTimeout(waiter.timer);
          waiter.resolve({ restored: message.restored, skipped: message.skipped, note: message.note });
        }
        return;
      }
      case "paletteError":
      case "screenshotError": {
        const pending = message.requestId ? this.pending.get(message.requestId) : undefined;
        if (pending) {
          this.pending.delete(message.requestId);
          clearTimeout(pending.timer);
          pending.reject(new Error(message.message));
        }
        return;
      }
      case "error": {
        if (message.requestId && this.pending.has(message.requestId)) {
          const pending = this.pending.get(message.requestId)!;
          this.pending.delete(message.requestId);
          clearTimeout(pending.timer);
          pending.reject(new Error(message.message));
          return;
        }
        if (this.undoWaiter) {
          const waiter = this.undoWaiter;
          this.undoWaiter = null;
          clearTimeout(waiter.timer);
          waiter.reject(new Error(message.message));
        }
        return;
      }
      default: {
        if (message.requestId && this.pending.has(message.requestId)) {
          const pending = this.pending.get(message.requestId)!;
          this.pending.delete(message.requestId);
          clearTimeout(pending.timer);
          pending.resolve(message);
        }
      }
    }
  }

  private rejectAll(reason: string): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error(reason));
      this.pending.delete(id);
    }
    for (const [id, job] of this.jobs) {
      job.reject?.(new Error(reason));
      this.jobs.delete(id);
    }
    if (this.undoWaiter) {
      clearTimeout(this.undoWaiter.timer);
      this.undoWaiter.reject(new Error(reason));
      this.undoWaiter = null;
    }
  }

  private sendRaw(payload: unknown): Promise<void> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("not connected to the game"));
    }
    return new Promise((resolve, reject) => {
      ws.send(JSON.stringify(payload), (error) => (error ? reject(error) : resolve()));
    });
  }

  private async request<T = any>(payload: Record<string, unknown>, timeoutMs = 15000): Promise<T> {
    await this.ensureConnected();
    return new Promise<T>((resolve, reject) => {
      const requestId = `r${++this.requestSeq}`;
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`request '${String(payload.type)}' timed out`));
      }, timeoutMs);
      this.pending.set(requestId, { resolve, reject, timer });
      this.sendRaw({ ...payload, requestId }).catch((error) => {
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(error);
      });
    });
  }

  async getPlayerState(): Promise<PlayerState> {
    return this.request<PlayerState>({ type: "playerState" }, 10000);
  }

  async getPalette(force = false): Promise<Palette> {
    if (!force && this.paletteCache && Date.now() - this.paletteCache.at < PALETTE_TTL_MS) {
      return this.paletteCache.palette;
    }
    const response = await this.request<{ palette: Palette }>({ type: "paletteQuery" }, 65000);
    this.paletteCache = { palette: response.palette, at: Date.now() };
    return response.palette;
  }

  async runJob(ops: Op[], timeoutMs: number): Promise<JobResult> {
    await this.ensureConnected();
    const jobId = `j_${randomUUID().replace(/-/g, "").slice(0, 10)}`;
    const job: JobState = { done: 0, total: ops.length };
    const completion = new Promise<JobResult>((resolve, reject) => {
      job.resolve = resolve;
      job.reject = reject;
    });
    this.jobs.set(jobId, job);
    try {
      for (let offset = 0, seq = 0; offset < ops.length; offset += CHUNK_SIZE, seq++) {
        const chunk = ops.slice(offset, offset + CHUNK_SIZE);
        await this.sendRaw({
          type: "buildJob",
          jobId,
          seq,
          last: offset + CHUNK_SIZE >= ops.length,
          ops: chunk,
        });
      }
    } catch (error) {
      this.jobs.delete(jobId);
      throw error;
    }
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs));
    const result = await Promise.race([completion, timeout]);
    if (result) {
      return result;
    }
    const state = this.jobs.get(jobId);
    return {
      status: "running",
      jobId,
      done: state?.done ?? 0,
      total: state?.total ?? ops.length,
      strategy: state?.strategy,
    };
  }

  async undo(timeoutMs = 120000): Promise<{ restored: number; skipped: number; note?: string }> {
    await this.ensureConnected();
    const completion = new Promise<{ restored: number; skipped: number; note?: string }>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.undoWaiter = null;
        reject(new Error("undo timed out"));
      }, timeoutMs);
      this.undoWaiter = { resolve, reject, timer };
    });
    await this.sendRaw({ type: "undo" });
    return completion;
  }

  async cancel(jobId?: string): Promise<boolean> {
    const response = await this.request<{ ok: boolean }>({ type: "cancelJob", jobId }, 5000);
    return response.ok;
  }

  async screenshot(options: { pos?: [number, number, number]; yaw?: number; pitch?: number }): Promise<{
    pngBase64: string;
    width: number;
    height: number;
  }> {
    return this.request({ type: "screenshot", ...options }, 30000);
  }
}

function tokenPath(): string {
  const override = process.env.MCP_MC_CONFIG_DIR;
  if (override) {
    return join(override, "token");
  }
  const home = homedir();
  if (process.platform === "darwin") {
    return join(home, "Library", "Application Support", "minecraft", "config", "mcp-for-minecraft", "token");
  }
  if (process.platform === "win32") {
    return join(process.env.APPDATA ?? join(home, "AppData", "Roaming"), ".minecraft", "config", "mcp-for-minecraft", "token");
  }
  return join(home, ".minecraft", "config", "mcp-for-minecraft", "token");
}

export function readToken(): string {
  const fromEnv = process.env.MCP_MC_TOKEN;
  if (fromEnv && fromEnv.trim().length > 0) {
    return fromEnv.trim();
  }
  const file = tokenPath();
  try {
    const token = readFileSync(file, "utf8").trim();
    if (token.length < 32) {
      throw new Error("token file is invalid");
    }
    return token;
  } catch (error) {
    throw new Error(`could not read the bridge token at ${file}; start Minecraft with the mod once, or set MCP_MC_TOKEN`);
  }
}
