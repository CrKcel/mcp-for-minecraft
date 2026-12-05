import type {
  Bounds,
  JobPayload,
  Palette,
} from "./domain.js";
import type {
  ChatSendResult,
  ClientSyncOptions,
  ClientSyncResult,
  EventSubscriptionConfig,
  EventsResult,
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
import {
  EventHub,
  type EventReadQuery,
  type EventReadResult,
  type WatchCondition,
  type WatchOptions,
  type WatchOutcome,
} from "./bridge/events.js";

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
  private readonly events = new EventHub(this.connection);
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

  /**
   * Clears the pause screen, lets the client tick and optionally waits for one
   * chunk to load. `clientSynced:false` means the client never ticked (window
   * minimized / process throttled) or the requested chunk stayed unloaded; the
   * call itself only rejects on transport/protocol errors.
   */
  async clientSync(options: ClientSyncOptions = {}): Promise<ClientSyncResult> {
    const ticks = Math.min(200, Math.max(1, Math.round(options.ticks ?? 10)));
    const payload: Record<string, unknown> = { type: "clientSync", ticks };
    if (options.pos) {
      payload.pos = options.pos;
    }
    return this.connection.request<ClientSyncResult>(payload, Math.max(4000, ticks * 100 + 4000));
  }

  /** Sends a public chat message, or a private one when target is set. */
  async sendChat(message: string, target?: string): Promise<ChatSendResult> {
    const payload: Record<string, unknown> = { type: "chat", op: "send", message };
    if (target !== undefined) {
      payload.target = target;
    }
    return this.connection.request<ChatSendResult>(payload, 15000);
  }

  subscribeEvents(config: EventSubscriptionConfig): Promise<EventsResult> {
    return this.events.subscribeEvents(config);
  }

  getEventStatus(): Promise<EventsResult> {
    return this.events.status();
  }

  readEvents(query: EventReadQuery = {}): Promise<EventReadResult> {
    return this.events.readEvents(query);
  }

  watchFor(condition: WatchCondition, options: WatchOptions): Promise<WatchOutcome> {
    return this.events.watch(condition, options);
  }

  /** Rejects pending watchers (auxiliary shutdown hook; connection.stop() covers transport). */
  stopEvents(): void {
    this.events.stop();
  }
}
