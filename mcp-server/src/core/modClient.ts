import type {
  Bounds,
  JobPayload,
  Palette,
} from "./domain.js";
import type {
  JobHistoryResult,
  JobResult,
  LitematicExportResult,
  PlayerState,
  RunCommandResult,
  ScreenshotOptions,
  ScreenshotResult,
  UndoResult,
  WorldQueryResult,
} from "./protocol.js";
import { BridgeConnection } from "./bridge/connection.js";
import { JobTracker } from "./bridge/jobs.js";

const PALETTE_TTL_MS = 10 * 60 * 1000;

export interface JobMeta {
  origin?: [number, number, number] | null;
  bbox?: Bounds | null;
}

export interface ReconnectInfo {
  attempt: number;
  inProgress: boolean;
  scheduled: boolean;
}

/**
 * Domain facade over the bridge: connection/transport concerns live in
 * bridge/connection.ts, job streaming and undo in bridge/jobs.ts. This class
 * adds the palette cache and the per-feature request methods the tool modules
 * call.
 */
export class ModClient {
  private readonly connection = new BridgeConnection();
  private readonly jobs = new JobTracker(this.connection);
  private paletteCache: { palette: Palette; at: number } | null = null;

  constructor() {
    this.connection.setDelegate(this.jobs);
  }

  get connected(): boolean {
    return this.connection.connected;
  }

  get info(): Record<string, unknown> | null {
    return this.connection.info;
  }

  get protocol(): number {
    return this.connection.protocol;
  }

  get compatibilityError(): string | null {
    return this.connection.compatibilityError;
  }

  get error(): string | null {
    return this.connection.error;
  }

  get reconnectInfo(): ReconnectInfo {
    return this.connection.reconnectInfo;
  }

  onDisconnect(listener: () => void): () => void {
    return this.connection.onDisconnect(listener);
  }

  onReconnect(listener: () => void): () => void {
    return this.connection.onReconnect(listener);
  }

  async ensureConnected(): Promise<void> {
    return this.connection.ensureConnected();
  }

  stop(): void {
    this.connection.stop();
  }

  async getPlayerState(): Promise<PlayerState> {
    return this.connection.request<PlayerState>({ type: "playerState" }, 10000);
  }

  async getPalette(force = false): Promise<Palette> {
    if (!force && this.paletteCache && Date.now() - this.paletteCache.at < PALETTE_TTL_MS) {
      return this.paletteCache.palette;
    }
    const response = await this.connection.request<{ palette: Palette }>({ type: "paletteQuery" }, 65000);
    if (!response || typeof response !== "object" || !response.palette) {
      throw new Error("paletteQuery response is missing the palette field (mod/server protocol mismatch?)");
    }
    this.paletteCache = { palette: response.palette, at: Date.now() };
    return response.palette;
  }

  async worldQuery(payload: Record<string, unknown>, timeoutMs = 30000): Promise<WorldQueryResult> {
    return this.connection.request<WorldQueryResult>({ type: "worldQuery", ...payload }, timeoutMs);
  }

  async getJobHistory(limit = 20): Promise<JobHistoryResult> {
    return this.connection.request<JobHistoryResult>({ type: "jobHistory", limit }, 15000);
  }

  async runCommand(command: string, waitTicks?: number): Promise<RunCommandResult> {
    return this.connection.request<RunCommandResult>({ type: "command", command, waitTicks }, 30000);
  }

  /**
   * Runs one survival op (state/scan/inventory/walk/attack/dig/…) on the mod.
   * Sustained ops (walk/follow/attack) resolve only when the action finishes,
   * so pass a timeout large enough for the requested tick budget.
   */
  async survival<T = any>(payload: Record<string, unknown>, timeoutMs = 30000): Promise<T> {
    return this.connection.request<T>({ type: "survival", ...payload }, timeoutMs);
  }

  /**
   * Runs one world-session op (listSaves/createWorld/openSave/connectServer/
   * leaveWorld). Create/open/connect resolve as soon as the mod has started the
   * vanilla flow; poll getPlayerState to wait for the world itself.
   */
  async session<T = any>(payload: Record<string, unknown>, timeoutMs = 30000): Promise<T> {
    return this.connection.request<T>({ type: "session", ...payload }, timeoutMs);
  }

  runJob(payload: JobPayload, timeoutMs: number, meta?: JobMeta): Promise<JobResult> {
    return this.jobs.runJob(payload, timeoutMs, meta);
  }

  undo(timeoutMs?: number): Promise<UndoResult> {
    return this.jobs.undo(timeoutMs);
  }

  cancel(jobId?: string): Promise<boolean> {
    return this.jobs.cancel(jobId);
  }

  exportLitematic(
    payload: JobPayload,
    options?: { name?: string; autoLoad?: boolean },
    timeoutMs?: number,
  ): Promise<LitematicExportResult> {
    return this.jobs.exportLitematic(payload, options, timeoutMs);
  }

  async screenshot(options: ScreenshotOptions): Promise<ScreenshotResult> {
    return this.connection.request<ScreenshotResult>({ type: "screenshot", ...options }, 30000);
  }
}
