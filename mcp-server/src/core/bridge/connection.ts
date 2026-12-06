import WebSocket from "ws";
import { PROTOCOL } from "./constants.js";
import type { PlayerStateChanged } from "../protocol.js";

/**
 * WebSocket transport: connect/handshake/heartbeat/reconnect, the pending-RPC
 * map and first-chance message routing. Job/undo lifecycle messages are handed
 * to the delegate (JobTracker); everything this layer cannot answer falls back
 * to the delegate's error handling.
 */

interface PendingRequest {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

const RECONNECT_MAX_DELAY_MS = 30_000;
const HEARTBEAT_INTERVAL_MS = 15_000;

/** Job/undo lifecycle hooks the connection calls into. Implemented by JobTracker. */
export interface BridgeEventHandler {
  /** Handles job/undo lifecycle messages (jobQueued/…/undoDone). */
  handleMessage(message: Record<string, any>): void;
  /**
   * Handles the shared "error" fallback after pending-RPC rejection (undo
   * waiter, tracked job, undo-shaped message). Returns true when handled.
   */
  handleError(message: Record<string, any>, error: Error): boolean;
  /** Rejects all in-flight jobs and undo waiters. */
  rejectAll(reason: string): void;
}

export class BridgeConnection {
  private ws: WebSocket | null = null;
  private connecting: Promise<void> | null = null;
  private ready = false;
  private helloInfo: Record<string, unknown> | null = null;
  private requestSeq = 0;
  private readonly pending = new Map<string, PendingRequest>();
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
  private readonly eventListeners = new Set<(message: Record<string, any>) => void>();
  private readonly playerStateListeners = new Set<(state: PlayerStateChanged) => void>();
  private delegate: BridgeEventHandler | null = null;

  setDelegate(delegate: BridgeEventHandler): void {
    this.delegate = delegate;
  }

  /** Registers a game-event push listener; returns an unsubscribe function. */
  onEvent(listener: (message: Record<string, any>) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  /** Registers a disclosure-state push listener; returns an unsubscribe function. */
  onPlayerStateChanged(listener: (state: PlayerStateChanged) => void): () => void {
    this.playerStateListeners.add(listener);
    return () => this.playerStateListeners.delete(listener);
  }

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

  get reconnectInfo(): { attempt: number; inProgress: boolean; scheduled: boolean } {
    return {
      attempt: this.reconnectAttempt,
      inProgress: this.reconnecting,
      scheduled: this.reconnectTimer !== null,
    };
  }

  onDisconnect(listener: () => void): () => void {
    this.disconnectListeners.add(listener);
    return () => this.disconnectListeners.delete(listener);
  }

  onReconnect(listener: () => void): () => void {
    this.reconnectListeners.add(listener);
    return () => this.reconnectListeners.delete(listener);
  }

  setLastError(message: string): void {
    this.lastError = message;
  }

  nextRequestId(prefix: string): string {
    return `${prefix}${++this.requestSeq}`;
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
    this.dispatchMessage(message, handshakeResolve);
  }

  /** Routes one decoded message; extracted so push-event dispatch is unit-testable without a socket. */
  dispatchMessage(message: Record<string, any>, handshakeResolve?: () => void): void {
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
      case "playerStateChanged": {
        const state: PlayerStateChanged = {
          inWorld: message.inWorld === true,
          gameMode: typeof message.gameMode === "string" ? message.gameMode : undefined,
          creative: message.creative === true,
          spectator: message.spectator === true,
        };
        for (const listener of this.playerStateListeners) {
          try {
            listener(state);
          } catch (error) {
            console.error("[mcp-for-minecraft] failed to handle player state push", error);
          }
        }
        return;
      }
      case "event": {
        for (const listener of this.eventListeners) {
          try {
            listener(message);
          } catch (error) {
            console.error("[mcp-for-minecraft] failed to handle game event", error);
          }
        }
        return;
      }
      case "jobQueued":
      case "jobAccepted":
      case "progress":
      case "jobDone":
      case "jobError":
      case "undoDone": {
        this.delegate?.handleMessage(message);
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
        if (this.delegate?.handleError(message, error)) {
          return;
        }
        this.lastError = message.message ?? "unknown error";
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

  rejectAll(reason: string): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error(reason));
      this.pending.delete(id);
    }
    this.delegate?.rejectAll(reason);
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

  sendRaw(payload: unknown): Promise<void> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("not connected to the game"));
    }
    return new Promise((resolve, reject) => {
      ws.send(JSON.stringify(payload), (error) => (error ? reject(error) : resolve()));
    });
  }

  async request<T = any>(payload: Record<string, unknown>, timeoutMs = 15000): Promise<T> {
    await this.ensureConnected();
    return new Promise<T>((resolve, reject) => {
      const requestId = this.nextRequestId("r");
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

  /**
   * Registers a pending entry under an externally chosen request id and runs a
   * streaming sender against it; the response (routed through the default
   * pending resolution) settles the returned promise. Used by the job-streaming
   * submissions (exportLitematic) whose reply comes after all frames are sent.
   */
  runPendingStream<T>(
    requestId: string,
    timeoutMs: number,
    timeoutMessage: string,
    stream: (aborted: () => boolean) => Promise<void>,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let aborted = false;
      const timer = setTimeout(() => {
        // Stop streaming further chunks: once the caller sees "timed out" the
        // mod must not keep assembling the export behind our back.
        aborted = true;
        this.pending.delete(requestId);
        reject(new Error(timeoutMessage));
      }, timeoutMs);
      this.pending.set(requestId, { resolve: resolve as (value: any) => void, reject, timer });
      stream(() => aborted).catch((error) => {
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(error as Error);
      });
    });
  }
}
