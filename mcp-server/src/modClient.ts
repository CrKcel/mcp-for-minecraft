import WebSocket from "ws";
import { randomUUID } from "node:crypto";
import { packJobChunks } from "./opCodec.js";
import type {
  Bounds,
  JobHistoryResult,
  JobPayload,
  JobResult,
  JobSafety,
  LitematicExportResult,
  Palette,
  PlayerState,
  RunCommandResult,
  ScreenshotOptions,
  ScreenshotResult,
  UndoResult,
  WorldQueryResult,
} from "./types.js";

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
  origin: [number, number, number] | null;
  bbox: Bounds | null;
  invalid?: number;
  invalidSamples?: string[];
  invalidData?: number;
  invalidDataSamples?: string[];
  invalidEntities?: number;
  invalidEntitySamples?: string[];
  requestedData?: number;
  requestedEntities?: number;
  warnings?: string[];
  safety?: JobSafety | null;
  timedOutAt?: number;
}

interface UndoWaiter {
  requestId: string;
  resolve: (value: UndoResult) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export interface JobMeta {
  origin?: [number, number, number] | null;
  bbox?: Bounds | null;
}

export interface ReconnectInfo {
  attempt: number;
  inProgress: boolean;
  scheduled: boolean;
}

const PROTOCOL = 10;
const CHUNK_SIZE = 4000;
const PALETTE_TTL_MS = 10 * 60 * 1000;
const RECONNECT_MAX_DELAY_MS = 30_000;
const HEARTBEAT_INTERVAL_MS = 15_000;
const TIMED_OUT_JOB_TTL_MS = 15 * 60 * 1000;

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
  private versionError: string | null = null;
  private hasConnectedOnce = false;
  private reconnectAttempt = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnecting = false;
  private stopping = false;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private peerAlive = true;
  private readonly disconnectListeners = new Set<() => void>();
  private readonly reconnectListeners = new Set<() => void>();

  get connected(): boolean {
    return this.ready && this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  get info(): Record<string, unknown> | null {
    return this.helloInfo;
  }

  get protocol(): number {
    return Number(this.helloInfo?.protocol ?? 0);
  }

  get compatibilityError(): string | null {
    return this.versionError;
  }

  get error(): string | null {
    return this.lastError;
  }

  get reconnectInfo(): ReconnectInfo {
    return {
      attempt: this.reconnectAttempt,
      inProgress: this.reconnecting,
      scheduled: this.reconnectTimer !== null,
    };
  }

  private get undoInProgress(): boolean {
    return this.undoWaiter !== null;
  }

  onDisconnect(listener: () => void): () => void {
    this.disconnectListeners.add(listener);
    return () => this.disconnectListeners.delete(listener);
  }

  onReconnect(listener: () => void): () => void {
    this.reconnectListeners.add(listener);
    return () => this.reconnectListeners.delete(listener);
  }

  private notifyDisconnect(): void {
    for (const listener of this.disconnectListeners) {
      try {
        listener();
      } catch {
        // a failing listener must not break cleanup
      }
    }
  }

  private notifyReconnect(): void {
    for (const listener of this.reconnectListeners) {
      try {
        listener();
      } catch {
        // a failing listener must not break cleanup
      }
    }
  }

  async ensureConnected(): Promise<void> {
    if (this.connected) {
      return;
    }
    if (this.stopping) {
      throw new Error("MCP bridge is shutting down");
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
        this.peerAlive = true;
        this.startHeartbeat(ws);
        ws.send(JSON.stringify({ type: "hello", client: "mcp-for-minecraft-server" }));
      });
      ws.on("pong", () => {
        this.peerAlive = true;
      });
      ws.on("message", (data) => this.onMessage(data.toString(), finishOk));
      ws.on("error", (error) => {
        this.lastError = error.message;
        finishErr(new Error(`could not connect to the game: ${error.message}`));
      });
      ws.on("close", () => {
        this.stopHeartbeat();
        const wasActive = this.ws === ws;
        if (wasActive) {
          this.ws = null;
          this.ready = false;
          this.helloInfo = null;
          this.versionError = null;
          this.lastError = "connection to the game closed";
          this.rejectAll("connection to the game closed");
          this.notifyDisconnect();
          this.scheduleReconnect();
        }
        finishErr(new Error("connection closed before handshake"));
      });
    });
  }

  private onMessage(raw: string, handshakeResolve?: () => void): void {
    try {
      this.handleMessage(raw, handshakeResolve);
    } catch (error) {
      this.lastError = (error as Error).message;
      console.error("[mcp-for-minecraft] failed to handle message", error);
    }
  }

  private handleMessage(raw: string, handshakeResolve?: () => void): void {
    let message: any;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    switch (message.type) {
      case "helloAck": {
        const isReconnect = this.hasConnectedOnce;
        this.ready = true;
        this.helloInfo = message;
        this.versionError =
          message.protocol === PROTOCOL
            ? null
            : `mod protocol ${message.protocol ?? "unknown"} does not match MCP server protocol ${PROTOCOL}; rebuild and reinstall both the mod and the server.`;
        this.lastError = null;
        this.hasConnectedOnce = true;
        this.reconnectAttempt = 0;
        this.reconnecting = false;
        handshakeResolve?.();
        if (isReconnect) {
          this.notifyReconnect();
        }
        return;
      }
      case "jobQueued": {
        const job = this.jobs.get(message.jobId);
        if (job) {
          job.invalid = message.invalid ?? 0;
          job.invalidSamples = Array.isArray(message.invalidSamples) ? message.invalidSamples : [];
          job.invalidData = message.invalidData ?? 0;
          job.invalidDataSamples = Array.isArray(message.invalidDataSamples)
            ? message.invalidDataSamples
            : [];
          job.invalidEntities = message.invalidEntities ?? 0;
          job.invalidEntitySamples = Array.isArray(message.invalidEntitySamples)
            ? message.invalidEntitySamples
            : [];
          job.requestedData = message.dataTotal ?? 0;
          job.requestedEntities = message.entityTotal ?? 0;
          job.warnings = Array.isArray(message.warnings) ? message.warnings : [];
          job.safety = message.safety ?? null;
        }
        return;
      }
      case "jobAccepted": {
        const job = this.jobs.get(message.jobId);
        if (job) {
          job.total = message.total ?? job.total;
          job.strategy = message.strategy;
          if (message.origin) {
            job.origin = message.origin;
          }
          if (message.bbox) {
            job.bbox = message.bbox;
          }
          if (Array.isArray(message.warnings)) {
            job.warnings = message.warnings;
          }
          if (message.safety) {
            job.safety = message.safety;
          }
        }
        return;
      }
      case "progress": {
        const job = this.jobs.get(message.jobId);
        if (job) {
          if (typeof message.done === "number" && Number.isFinite(message.done)) {
            job.done = message.done;
          }
          if (typeof message.total === "number" && Number.isFinite(message.total)) {
            job.total = message.total;
          }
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
            undoDepth: message.undoDepth,
            undoBbox: message.undoBbox ?? null,
            origin: message.origin ?? job.origin ?? null,
            bbox: message.bbox ?? job.bbox ?? null,
            skipReasons: message.skipReasons ?? {},
            skippedSamples: Array.isArray(message.skippedSamples) ? message.skippedSamples : [],
            unverified: message.unverified ?? 0,
            warnings: Array.isArray(message.warnings) ? message.warnings : job.warnings ?? [],
            invalid: job.invalid,
            invalidSamples: job.invalidSamples,
            invalidData: job.invalidData,
            invalidDataSamples: job.invalidDataSamples,
            invalidEntities: job.invalidEntities,
            invalidEntitySamples: job.invalidEntitySamples,
            requestedData: job.requestedData ?? 0,
            dataApplied: message.dataApplied ?? 0,
            requestedEntities: job.requestedEntities ?? 0,
            entitiesApplied: message.entitiesApplied ?? 0,
            decorSkipped: message.decorSkipped ?? 0,
            safety: job.safety ?? null,
            pausedDuringJob: message.pausedDuringJob,
            windowActive: message.windowActive,
            serverPaused: message.serverPaused,
            pauseSuppressed: message.pauseSuppressed,
            viewMayBeStale: message.viewMayBeStale,
            note: message.note,
          });
        }
        return;
      }
      case "jobError": {
        const error = this.errorWithCode(message.message, message.code);
        const job = this.jobs.get(message.jobId);
        if (job) {
          this.jobs.delete(message.jobId);
          job.reject?.(error);
        }
        if (
          this.undoWaiter &&
          (message.requestId === this.undoWaiter.requestId || String(message.jobId ?? "").startsWith("undo-"))
        ) {
          this.rejectUndoWaiter(error);
        }
        this.lastError = message.message;
        return;
      }
      case "undoDone": {
        const waiter = this.undoWaiter;
        if (!waiter || (message.requestId && message.requestId !== waiter.requestId)) {
          return;
        }
        this.undoWaiter = null;
        clearTimeout(waiter.timer);
        waiter.resolve({
          undoneJobId: message.jobId,
          restored: message.restored,
          skipped: message.skipped,
          note: message.note,
          bbox: message.bbox ?? null,
          depthRemaining: message.undoDepth ?? 0,
          nextUndoBbox: message.undoBbox ?? null,
          partial: Boolean(message.partial),
          popped: Boolean(message.popped),
          skipReasons: message.skipReasons ?? {},
          skippedSamples: Array.isArray(message.skippedSamples) ? message.skippedSamples : [],
          unverified: message.unverified ?? 0,
        });
        return;
      }
      case "paletteError":
      case "screenshotError": {
        const pending = message.requestId ? this.pending.get(message.requestId) : undefined;
        if (pending) {
          this.pending.delete(message.requestId);
          clearTimeout(pending.timer);
          pending.reject(this.errorWithCode(message.message, message.code));
        }
        this.lastError = message.message;
        return;
      }
      case "error": {
        const error = this.errorWithCode(message.message, message.code);
        if (message.requestId && this.pending.has(message.requestId)) {
          const pending = this.pending.get(message.requestId)!;
          this.pending.delete(message.requestId);
          clearTimeout(pending.timer);
          pending.reject(error);
          return;
        }
        if (this.undoWaiter && message.requestId === this.undoWaiter.requestId) {
          this.rejectUndoWaiter(error);
          return;
        }
        if (message.jobId) {
          const job = this.jobs.get(message.jobId);
          if (job) {
            this.jobs.delete(message.jobId);
            job.reject?.(error);
            return;
          }
        }
        // Fallback for undo failures that carry neither a matching requestId nor a
        // tracked jobId. Only reject when the error clearly concerns undo, otherwise
        // an unrelated mod error would cancel a pending undo.
        if (
          this.undoWaiter &&
          !message.requestId &&
          typeof message.message === "string" &&
          message.message.toLowerCase().includes("undo")
        ) {
          this.rejectUndoWaiter(error);
        } else {
          this.lastError = message.message ?? "unknown error";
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

  private errorWithCode(message: string, code?: string): Error {
    const error = new Error(code ? `${message} (${code})` : message);
    if (code) {
      (error as Error & { code?: string }).code = code;
    }
    return error;
  }

  private rejectUndoWaiter(error: Error): void {
    const waiter = this.undoWaiter;
    if (!waiter) {
      return;
    }
    this.undoWaiter = null;
    clearTimeout(waiter.timer);
    waiter.reject(error);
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
      const waiter = this.undoWaiter;
      this.undoWaiter = null;
      clearTimeout(waiter.timer);
      waiter.reject(new Error(reason));
    }
  }

  /**
   * Detects half-open connections: a TCP link that silently dies (crashed game,
   * network drop without FIN) never fires `close`, so without keepalive the
   * client would report connected forever and never attempt to reconnect.
   * The mod's WebSocket server answers protocol-level pings automatically.
   */
  private startHeartbeat(ws: WebSocket): void {
    this.stopHeartbeat();
    this.peerAlive = true;
    this.heartbeatTimer = setInterval(() => {
      if (!this.peerAlive) {
        try {
          ws.terminate();
        } catch {
          // ignore
        }
        return;
      }
      this.peerAlive = false;
      try {
        ws.ping();
      } catch {
        // ignore: the close handler deals with a dead socket
      }
    }, HEARTBEAT_INTERVAL_MS);
    this.heartbeatTimer.unref?.();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.stopping || !this.hasConnectedOnce || this.reconnectTimer) {
      return;
    }
    const delay = Math.min(
      RECONNECT_MAX_DELAY_MS,
      1000 * 2 ** Math.min(this.reconnectAttempt, 5),
    );
    this.reconnectAttempt++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.stopping || this.connected) {
        return;
      }
      this.reconnecting = true;
      this.ensureConnected()
        .catch((error) => {
          this.lastError = (error as Error).message;
        })
        .finally(() => {
          this.reconnecting = false;
          if (!this.connected) {
            this.scheduleReconnect();
          }
        });
    }, delay);
  }

  stop(): void {
    this.stopping = true;
    this.stopHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    try {
      this.ws?.terminate();
    } catch {
      // ignore
    }
    this.ws = null;
    this.ready = false;
    // The close handler sees `this.ws === ws` as false after the reassignment
    // above, so in-flight callers and disconnect listeners must be settled here.
    this.rejectAll("MCP bridge is shutting down");
    this.notifyDisconnect();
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
    if (!response || typeof response !== "object" || !response.palette) {
      throw new Error("paletteQuery response is missing the palette field (mod/server protocol mismatch?)");
    }
    this.paletteCache = { palette: response.palette, at: Date.now() };
    return response.palette;
  }

  async worldQuery(payload: Record<string, unknown>, timeoutMs = 30000): Promise<WorldQueryResult> {
    return this.request<WorldQueryResult>({ type: "worldQuery", ...payload }, timeoutMs);
  }

  async getJobHistory(limit = 20): Promise<JobHistoryResult> {
    return this.request<JobHistoryResult>({ type: "jobHistory", limit }, 15000);
  }

  async runCommand(command: string, waitTicks?: number): Promise<RunCommandResult> {
    return this.request<RunCommandResult>({ type: "command", command, waitTicks }, 30000);
  }

  /**
   * Runs one survival op (state/scan/inventory/walk/attack/dig/…) on the mod.
   * Sustained ops (walk/follow/attack) resolve only when the action finishes,
   * so pass a timeout large enough for the requested tick budget.
   */
  async survival<T = any>(payload: Record<string, unknown>, timeoutMs = 30000): Promise<T> {
    return this.request<T>({ type: "survival", ...payload }, timeoutMs);
  }

  /**
   * Runs one world-session op (listSaves/createWorld/openSave/connectServer/
   * leaveWorld). Create/open/connect resolve as soon as the mod has started the
   * vanilla flow; poll getPlayerState to wait for the world itself.
   */
  async session<T = any>(payload: Record<string, unknown>, timeoutMs = 30000): Promise<T> {
    return this.request<T>({ type: "session", ...payload }, timeoutMs);
  }

  async runJob(payload: JobPayload, timeoutMs: number, meta?: JobMeta): Promise<JobResult> {
    await this.ensureConnected();
    const jobId = `j_${randomUUID().replace(/-/g, "").slice(0, 10)}`;
    const origin = meta?.origin ?? null;
    const bbox = meta?.bbox ?? null;
    const chunks = packJobChunks(payload.ops, payload.dataOps, payload.entityOps, CHUNK_SIZE);
    const total = payload.ops.length + payload.dataOps.length + payload.entityOps.length;
    const job: JobState = { done: 0, total, origin, bbox };
    const completion = new Promise<JobResult>((resolve, reject) => {
      job.resolve = resolve;
      job.reject = reject;
    });
    this.jobs.set(jobId, job);
    try {
      for (let seq = 0; seq < chunks.length; seq++) {
        const packed = chunks[seq];
        await this.sendRaw({
          type: "buildJob",
          jobId,
          seq,
          last: seq === chunks.length - 1,
          origin,
          blockTable: packed.blockTable,
          ops: packed.ops,
          ...(packed.dataOps ? { dataOps: packed.dataOps } : {}),
          ...(packed.entityOps ? { entityOps: packed.entityOps } : {}),
        });
      }
    } catch (error) {
      this.jobs.delete(jobId);
      this.cancel(jobId).catch(() => {
        // best effort: the connection may already be gone
      });
      throw error;
    }
    let timeoutHandle: NodeJS.Timeout | undefined;
    const timeout = new Promise<null>((resolve) => {
      timeoutHandle = setTimeout(() => resolve(null), timeoutMs);
    });
    const result = await Promise.race([completion, timeout]);
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }
    if (result) {
      return result;
    }
    // The mod keeps executing the job. Keep the entry so late progress/jobDone/
    // jobError messages stay traceable instead of being silently dropped; sweep
    // it later if the mod never reports back (e.g. the job stalled or the game
    // quit mid-run).
    const state = this.jobs.get(jobId);
    job.timedOutAt = Date.now();
    const sweep = setTimeout(() => {
      if (this.jobs.get(jobId) === job && job.timedOutAt) {
        this.jobs.delete(jobId);
      }
    }, TIMED_OUT_JOB_TTL_MS);
    sweep.unref?.();
    return {
      status: "running",
      jobId,
      done: state?.done ?? 0,
      total: state?.total ?? total,
      strategy: state?.strategy,
      origin,
      bbox,
      invalid: job.invalid,
      invalidSamples: job.invalidSamples,
      invalidData: job.invalidData,
      invalidDataSamples: job.invalidDataSamples,
      invalidEntities: job.invalidEntities,
      invalidEntitySamples: job.invalidEntitySamples,
      requestedData: job.requestedData ?? 0,
      requestedEntities: job.requestedEntities ?? 0,
      warnings: job.warnings,
      safety: job.safety ?? null,
    };
  }

  async undo(timeoutMs = 120000): Promise<UndoResult> {
    await this.ensureConnected();
    if (this.undoInProgress) {
      throw new Error("another undo is already in progress");
    }
    const requestId = `u${++this.requestSeq}`;
    const completion = new Promise<UndoResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.undoWaiter?.requestId === requestId) {
          this.undoWaiter = null;
        }
        reject(new Error("undo timed out"));
      }, timeoutMs);
      this.undoWaiter = { requestId, resolve, reject, timer };
    });
    try {
      await this.sendRaw({ type: "undo", requestId });
    } catch (error) {
      const waiter = this.undoWaiter;
      if (waiter?.requestId === requestId) {
        clearTimeout(waiter.timer);
        this.undoWaiter = null;
      } else {
        // The waiter was already cleared (e.g. the connection dropped and
        // rejectAll rejected `completion`); keep the rejection from surfacing
        // as an unhandled rejection since we throw a more specific error below.
        completion.catch(() => {});
      }
      throw error;
    }
    return completion;
  }

  async cancel(jobId?: string): Promise<boolean> {
    const response = await this.request<{ ok: boolean }>({ type: "cancelJob", jobId }, 5000);
    return response.ok;
  }

  /**
   * Streams the job to the game and exports it as a Litematica (投影) .litematic
   * projection file instead of placing blocks. Needs no build permission.
   */
  async exportLitematic(
    payload: JobPayload,
    options: { name?: string; autoLoad?: boolean } = {},
    timeoutMs = 60000,
  ): Promise<LitematicExportResult> {
    await this.ensureConnected();
    return new Promise<LitematicExportResult>((resolve, reject) => {
      const requestId = `e${++this.requestSeq}`;
      let aborted = false;
      const timer = setTimeout(() => {
        // Stop streaming further chunks: once the caller sees "timed out" the
        // mod must not keep assembling the export behind our back.
        aborted = true;
        this.pending.delete(requestId);
        reject(new Error("litematic export timed out"));
      }, timeoutMs);
      this.pending.set(requestId, { resolve, reject, timer });
      const jobId = `x_${randomUUID().replace(/-/g, "").slice(0, 10)}`;
      const chunks = packJobChunks(payload.ops, payload.dataOps, payload.entityOps, CHUNK_SIZE);
      (async () => {
        for (let seq = 0; seq < chunks.length; seq++) {
          if (aborted) {
            return;
          }
          const packed = chunks[seq];
          await this.sendRaw({
            type: "exportJob",
            jobId,
            seq,
            last: seq === chunks.length - 1,
            requestId,
            name: options.name ?? `mcp-${jobId}`,
            autoLoad: options.autoLoad ?? true,
            blockTable: packed.blockTable,
            ops: packed.ops,
            ...(packed.dataOps ? { dataOps: packed.dataOps } : {}),
            ...(packed.entityOps ? { entityOps: packed.entityOps } : {}),
          });
        }
      })().catch((error) => {
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(error as Error);
      });
    });
  }

  async screenshot(options: ScreenshotOptions): Promise<ScreenshotResult> {
    return this.request<ScreenshotResult>({ type: "screenshot", ...options }, 30000);
  }
}
