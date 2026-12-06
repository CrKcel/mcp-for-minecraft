import { randomUUID } from "node:crypto";
import { packJobChunks } from "../opCodec.js";
import type { Bounds, JobPayload } from "../domain.js";
import type {
  JobResult,
  JobSafety,
  LitematicExportResult,
  UndoResult,
} from "../protocol.js";
import type { BridgeEventHandler, BridgeConnection } from "./connection.js";
import { CHUNK_SIZE } from "./constants.js";

/**
 * Job/undo lifecycle: the tracked job states, the streamed build/export
 * submissions and the undo waiter. Message handling is driven by
 * BridgeConnection; transport access goes through the connection.
 */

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

const TIMED_OUT_JOB_TTL_MS = 15 * 60 * 1000;

export class JobTracker implements BridgeEventHandler {
  private readonly connection: BridgeConnection;
  private readonly jobs = new Map<string, JobState>();
  private undoWaiter: UndoWaiter | null = null;

  constructor(connection: BridgeConnection) {
    this.connection = connection;
  }

  private get undoInProgress(): boolean {
    return this.undoWaiter !== null;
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

  /** The invalid-/requested-field block shared by the done and running job results. */
  private jobStateFields(job: JobState, overrides: Record<string, unknown> = {}) {
    return {
      invalid: job.invalid,
      invalidSamples: job.invalidSamples,
      invalidData: job.invalidData,
      invalidDataSamples: job.invalidDataSamples,
      invalidEntities: job.invalidEntities,
      invalidEntitySamples: job.invalidEntitySamples,
      requestedData: job.requestedData ?? 0,
      requestedEntities: job.requestedEntities ?? 0,
      ...overrides,
      safety: job.safety ?? null,
    };
  }

  /** The packed-frame fields shared by the buildJob and exportJob streams. */
  private packedFields(packed: ReturnType<typeof packJobChunks>[number]) {
    return {
      blockTable: packed.blockTable,
      ops: packed.ops,
      ...(packed.dataOps ? { dataOps: packed.dataOps } : {}),
      ...(packed.entityOps ? { entityOps: packed.entityOps } : {}),
      ...(packed.removeEntities ? { removeEntities: packed.removeEntities } : {}),
    };
  }

  handleMessage(message: Record<string, any>): void {
    switch (message.type) {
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
            ...this.jobStateFields(job, {
              dataApplied: message.dataApplied ?? 0,
              entitiesApplied: message.entitiesApplied ?? 0,
              entitiesRemoved: message.entitiesRemoved ?? 0,
              spawnedEntities: Array.isArray(message.spawnedEntities) ? message.spawnedEntities : [],
              decorSkipped: message.decorSkipped ?? 0,
            }),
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
        this.connection.setLastError(message.message);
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
      default:
        return;
    }
  }

  handleError(message: Record<string, any>, error: Error): boolean {
    if (this.undoWaiter && message.requestId === this.undoWaiter.requestId) {
      this.rejectUndoWaiter(error);
      return true;
    }
    if (message.jobId) {
      const job = this.jobs.get(message.jobId);
      if (job) {
        this.jobs.delete(message.jobId);
        job.reject?.(error);
        return true;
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
      return true;
    }
    return false;
  }

  rejectAll(reason: string): void {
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

  async runJob(payload: JobPayload, timeoutMs: number, meta?: { origin?: [number, number, number] | null; bbox?: Bounds | null }): Promise<JobResult> {
    await this.connection.ensureConnected();
    const jobId = `j_${randomUUID().replace(/-/g, "").slice(0, 10)}`;
    const origin = meta?.origin ?? null;
    const bbox = meta?.bbox ?? null;
    const removeEntities = payload.removeEntities ?? [];
    const chunks = packJobChunks(payload.ops, payload.dataOps, payload.entityOps, CHUNK_SIZE, removeEntities);
    const total = payload.ops.length + payload.dataOps.length + payload.entityOps.length + removeEntities.length;
    const job: JobState = { done: 0, total, origin, bbox };
    const completion = new Promise<JobResult>((resolve, reject) => {
      job.resolve = resolve;
      job.reject = reject;
    });
    this.jobs.set(jobId, job);
    try {
      for (let seq = 0; seq < chunks.length; seq++) {
        const packed = chunks[seq];
        await this.connection.sendRaw({
          type: "buildJob",
          jobId,
          seq,
          last: seq === chunks.length - 1,
          origin,
          ...this.packedFields(packed),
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
      ...this.jobStateFields(state ?? job),
    };
  }

  async undo(timeoutMs = 120000): Promise<UndoResult> {
    await this.connection.ensureConnected();
    if (this.undoInProgress) {
      throw new Error("another undo is already in progress");
    }
    const requestId = this.connection.nextRequestId("u");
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
      await this.connection.sendRaw({ type: "undo", requestId });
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
    const response = await this.connection.request<{ ok: boolean }>({ type: "cancelJob", jobId }, 5000);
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
    await this.connection.ensureConnected();
    const requestId = this.connection.nextRequestId("e");
    const jobId = `x_${randomUUID().replace(/-/g, "").slice(0, 10)}`;
    const chunks = packJobChunks(payload.ops, payload.dataOps, payload.entityOps, CHUNK_SIZE);
    return this.connection.runPendingStream<LitematicExportResult>(
      requestId,
      timeoutMs,
      "litematic export timed out",
      async (aborted) => {
        for (let seq = 0; seq < chunks.length; seq++) {
          if (aborted()) {
            return;
          }
          const packed = chunks[seq];
          await this.connection.sendRaw({
            type: "exportJob",
            jobId,
            seq,
            last: seq === chunks.length - 1,
            requestId,
            name: options.name ?? `mcp-${jobId}`,
            autoLoad: options.autoLoad ?? true,
            ...this.packedFields(packed),
          });
        }
      },
    );
  }
}
