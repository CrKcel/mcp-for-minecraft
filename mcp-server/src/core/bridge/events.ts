import {
  DEFAULT_EVENT_KINDS,
  EVENT_KINDS,
  type ChatEventData,
  type EntityNearConfig,
  type EventKind,
  type EventSubscriptionConfig,
  type EventsResult,
  type GameEventMessage,
} from "../protocol.js";
import type { BridgeConnection } from "./connection.js";

/**
 * Bounded in-memory store for the mod's game-event stream plus the one-shot
 * waiters behind `watch_for`. The mod only pushes; history, cursors, gap
 * detection and condition matching all live here. Subscription configuration is
 * merged and serialised through a promise chain so concurrent watches cannot
 * clobber each other.
 */

const BUFFER_CAPACITY = 1000;
const MAX_GAPS = 32;
const MAX_WAITERS = 64;

export interface EventRecord extends GameEventMessage {
  /** Opaque cursor "<streamId>:<seq>". */
  cursor: string;
}

export interface EventGap {
  after: string;
  before: string;
  missing: number;
}

export interface EventReadQuery {
  since?: string;
  types?: EventKind[];
  limit?: number;
}

export interface EventReadResult {
  events: EventRecord[];
  /** Watermark to pass as the next `since`; advances past scanned (even unmatched) events. */
  nextCursor: string | null;
  hasMore: boolean;
  continuous: boolean;
  streamReset: boolean;
  gaps: EventGap[];
  buffer: { capacity: number; size: number; oldestCursor: string | null; latestCursor: string | null };
}

export type WatchCondition =
  | { kind: "chat"; substring?: string; regex?: string; sender?: string; ignoreCase?: boolean }
  | { kind: "health_below"; threshold: number }
  | { kind: "hurt" }
  | { kind: "death" }
  | { kind: "entity_near"; entityType?: string; hostile?: boolean; radius?: number }
  | { kind: "player_join"; name: string }
  | { kind: "player_leave"; name: string }
  | { kind: "block_change"; from: [number, number, number]; to: [number, number, number] };

export interface WatchOptions {
  since?: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface WatchMatch {
  status: "matched";
  event: EventRecord;
  elapsedMs: number;
  nextCursor: string;
}

export interface WatchTimeout {
  status: "timeout";
  matched: false;
  nextCursor: string | null;
  hint: string;
}

export type WatchOutcome = WatchMatch | WatchTimeout;

interface ParsedCursor {
  streamId: string;
  seq: number;
}

interface Waiter {
  id: number;
  test: (event: EventRecord) => boolean;
  resolve: (outcome: WatchOutcome) => void;
  reject: (error: Error) => void;
  promise: Promise<WatchOutcome>;
  timer: NodeJS.Timeout;
  signal?: AbortSignal;
  abortHandler?: () => void;
  startedAt: number;
  settled: boolean;
}

interface DesiredSubscription {
  events: Set<EventKind>;
  entityNear: Required<Pick<EntityNearConfig, "radius" | "cooldownTicks">> & EntityNearConfig | null;
  blockRegions: Array<{ from: [number, number, number]; to: [number, number, number] }>;
}

export function normalizeRegion(from: [number, number, number], to: [number, number, number]) {
  return {
    from: [Math.min(from[0], to[0]), Math.min(from[1], to[1]), Math.min(from[2], to[2])] as [number, number, number],
    to: [Math.max(from[0], to[0]), Math.max(from[1], to[1]), Math.max(from[2], to[2])] as [number, number, number],
  };
}

function sameRegion(
  a: { from: [number, number, number]; to: [number, number, number] },
  b: { from: [number, number, number]; to: [number, number, number] },
): boolean {
  return a.from[0] === b.from[0] && a.from[1] === b.from[1] && a.from[2] === b.from[2]
    && a.to[0] === b.to[0] && a.to[1] === b.to[1] && a.to[2] === b.to[2];
}

export class EventHub {
  private buffer: EventRecord[] = [];
  private streamId: string | null = null;
  private latestSeq = 0;
  private gaps: EventGap[] = [];
  private waiters = new Map<number, Waiter>();
  private waiterSeq = 0;
  private desired: DesiredSubscription | null = null;
  private applied = false;
  private configChain: Promise<unknown> = Promise.resolve();
  private stopped = false;

  constructor(private readonly connection: BridgeConnection) {
    connection.onEvent((message) => this.handleEvent(message));
    connection.onDisconnect(() => this.onDisconnect());
    connection.onReconnect(() => this.onReconnect());
  }

  // ------------------------------------------------------------------
  // Incoming events
  // ------------------------------------------------------------------

  private handleEvent(message: Record<string, any>): void {
    const streamId = message.streamId;
    const seq = message.seq;
    const kind = message.event;
    if (typeof streamId !== "string" || !streamId
      || typeof seq !== "number" || !Number.isInteger(seq) || seq < 1
      || typeof kind !== "string" || !(EVENT_KINDS as readonly string[]).includes(kind)) {
      return;
    }
    if (this.streamId !== streamId) {
      // A new stream begins (reconnect or mod restart): history stays readable
      // but earlier cursors are reported as a reset.
      this.streamId = streamId;
      this.latestSeq = 0;
    }
    if (seq <= this.latestSeq) {
      return;
    }
    if (this.latestSeq > 0 && seq > this.latestSeq + 1) {
      this.gaps.push({
        after: this.cursorFor(this.latestSeq),
        before: this.cursorFor(seq),
        missing: seq - this.latestSeq - 1,
      });
      if (this.gaps.length > MAX_GAPS) {
        this.gaps.splice(0, this.gaps.length - MAX_GAPS);
      }
    }
    this.latestSeq = seq;
    const record: EventRecord = {
      type: "event",
      streamId,
      seq,
      ts: typeof message.ts === "number" ? message.ts : Date.now(),
      tick: typeof message.tick === "number" ? message.tick : 0,
      event: kind as EventKind,
      dimension: typeof message.dimension === "string" ? message.dimension : null,
      data: message.data && typeof message.data === "object" ? message.data : {},
      cursor: this.cursorFor(seq),
    };
    this.buffer.push(record);
    if (this.buffer.length > BUFFER_CAPACITY) {
      this.buffer.splice(0, this.buffer.length - BUFFER_CAPACITY);
    }
    this.notifyWaiters(record);
    if (record.event === "world_leave") {
      this.rejectWaiters(new Error("left the world; the watch ended"), true);
    }
  }

  private notifyWaiters(record: EventRecord): void {
    if (this.waiters.size === 0) {
      return;
    }
    for (const waiter of [...this.waiters.values()]) {
      if (waiter.settled) {
        continue;
      }
      let matched = false;
      try {
        matched = waiter.test(record);
      } catch {
        matched = false;
      }
      if (matched) {
        this.settle(waiter, {
          status: "matched",
          event: record,
          elapsedMs: Date.now() - waiter.startedAt,
          nextCursor: record.cursor,
        });
      }
    }
  }

  private settle(waiter: Waiter, outcome: WatchOutcome): void {
    waiter.settled = true;
    this.waiters.delete(waiter.id);
    clearTimeout(waiter.timer);
    if (waiter.signal && waiter.abortHandler) {
      try {
        waiter.signal.removeEventListener("abort", waiter.abortHandler);
      } catch {
        // ignore
      }
    }
    waiter.resolve(outcome);
  }

  private rejectWaiters(error: Error, onlyIfNotSettled = false): void {
    for (const waiter of [...this.waiters.values()]) {
      if (onlyIfNotSettled && waiter.settled) {
        continue;
      }
      waiter.settled = true;
      this.waiters.delete(waiter.id);
      clearTimeout(waiter.timer);
      if (waiter.signal && waiter.abortHandler) {
        try {
          waiter.signal.removeEventListener("abort", waiter.abortHandler);
        } catch {
          // ignore
        }
      }
      waiter.reject(error);
    }
  }

  private onDisconnect(): void {
    this.applied = false;
    this.rejectWaiters(new Error("connection to the game closed"));
  }

  private onReconnect(): void {
    if (this.desired === null) {
      return;
    }
    this.enqueue(async () => {
      try {
        await this.applyDesired(false);
      } catch {
        this.applied = false;
      }
    }).catch(() => {});
  }

  /** Rejects every pending watch (server shutdown). */
  stop(reason = "MCP bridge is shutting down"): void {
    this.stopped = true;
    this.rejectWaiters(new Error(reason));
  }

  // ------------------------------------------------------------------
  // Cursors and reads
  // ------------------------------------------------------------------

  private cursorFor(seq: number): string {
    return `${this.streamId}:${seq}`;
  }

  private parseCursor(cursor: string): ParsedCursor | null {
    const divider = cursor.lastIndexOf(":");
    if (divider <= 0) {
      return null;
    }
    const streamId = cursor.slice(0, divider);
    const seq = Number(cursor.slice(divider + 1));
    if (!Number.isInteger(seq) || seq < 0) {
      return null;
    }
    return { streamId, seq };
  }

  private latestCursor(): string | null {
    return this.streamId === null ? null : this.cursorFor(this.latestSeq);
  }

  private seqOf(record: EventRecord): number {
    return record.seq;
  }

  /** Validates a `since` cursor for watching; throws when history cannot back it. */
  private validateSince(cursor: string): ParsedCursor {
    const parsed = this.parseCursor(cursor);
    if (!parsed) {
      throw new Error(`invalid cursor '${cursor}'`);
    }
    if (this.streamId === null || parsed.streamId !== this.streamId) {
      throw new Error(
        `stale cursor '${cursor}': the event stream was reset (reconnect); call events(action:'read') without ` +
          "since or use the cursor from its result",
      );
    }
    const oldest = this.buffer.length > 0 ? this.seqOf(this.buffer[0]) : this.latestSeq + 1;
    if (parsed.seq + 1 < oldest) {
      throw new Error(
        `stale cursor '${cursor}': older events were dropped from the buffer; call events(action:'read') without ` +
          "since to resynchronise",
      );
    }
    return parsed;
  }

  read(query: EventReadQuery = {}): EventReadResult {
    const types = query.types && query.types.length > 0 ? new Set(query.types) : null;
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
    const matches = (record: EventRecord) => !types || types.has(record.event);

    let streamReset = false;
    let continuous = true;
    let gaps: EventGap[] = [];
    let candidateStart = 0;
    let sinceSeq = -1;

    if (query.since !== undefined) {
      const parsed = this.parseCursor(query.since);
      if (!parsed) {
        throw new Error(`invalid cursor '${query.since}'`);
      }
      sinceSeq = parsed.seq;
      if (this.streamId === null || parsed.streamId !== this.streamId) {
        streamReset = true;
        continuous = false;
      } else {
        const oldest = this.buffer.length > 0 ? this.seqOf(this.buffer[0]) : this.latestSeq + 1;
        if (parsed.seq + 1 < oldest) {
          continuous = false;
          gaps = [{ after: query.since, before: this.cursorFor(oldest), missing: oldest - parsed.seq - 1 }];
        }
        candidateStart = this.buffer.findIndex((record) => this.seqOf(record) > sinceSeq);
        if (candidateStart < 0) {
          candidateStart = this.buffer.length;
        }
      }
      const detected = this.gaps.filter((gap) => {
        const after = this.parseCursor(gap.after);
        return after !== null && after.seq >= sinceSeq;
      });
      if (detected.length > 0) {
        continuous = false;
        gaps = [...gaps, ...detected];
      }
    }

    if (query.since === undefined) {
      // Newest `limit` matching events, chronological order.
      const filtered = this.buffer.filter(matches);
      const events = filtered.slice(Math.max(0, filtered.length - limit));
      return {
        events,
        nextCursor: this.latestCursor(),
        hasMore: false,
        continuous: true,
        streamReset: false,
        gaps: this.gaps.slice(),
        buffer: this.bufferInfo(),
      };
    }

    const events: EventRecord[] = [];
    let scanIndex = candidateStart;
    let watermark = sinceSeq >= 0 ? sinceSeq : 0;
    let hasMore = false;
    for (; scanIndex < this.buffer.length; scanIndex++) {
      const record = this.buffer[scanIndex];
      if (!matches(record)) {
        watermark = this.seqOf(record);
        continue;
      }
      if (events.length >= limit) {
        hasMore = true;
        break;
      }
      events.push(record);
      watermark = this.seqOf(record);
    }
    // The watermark only advances past events actually scanned.
    const nextCursor = this.streamId === null ? null : this.cursorFor(Math.max(watermark, sinceSeq));

    return {
      events,
      nextCursor,
      hasMore,
      continuous,
      streamReset,
      gaps,
      buffer: this.bufferInfo(),
    };
  }

  private bufferInfo() {
    return {
      capacity: BUFFER_CAPACITY,
      size: this.buffer.length,
      oldestCursor: this.buffer.length > 0 ? this.buffer[0].cursor : null,
      latestCursor: this.latestCursor(),
    };
  }

  // ------------------------------------------------------------------
  // Subscriptions
  // ------------------------------------------------------------------

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.configChain.then(task, task);
    this.configChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private defaultDesired(): DesiredSubscription {
    return { events: new Set(DEFAULT_EVENT_KINDS), entityNear: null, blockRegions: [] };
  }

  private serializeDesired(): Record<string, unknown> {
    const desired = this.desired ?? this.defaultDesired();
    return {
      events: [...desired.events],
      entityNear: desired.entityNear
        ? {
          radius: desired.entityNear.radius,
          type: desired.entityNear.type,
          hostile: desired.entityNear.hostile,
          cooldownTicks: desired.entityNear.cooldownTicks,
        }
        : null,
      blockRegions: desired.blockRegions.map((region, index) => ({
        id: `region${index + 1}`,
        from: region.from,
        to: region.to,
      })),
    };
  }

  private async applyDesired(snapshot: boolean): Promise<EventsResult> {
    const payload = { type: "events", op: "subscribe", ...this.serializeDesired(), snapshot };
    const result = await this.connection.request<EventsResult>(payload, 15000);
    this.applied = true;
    return result;
  }

  /** Full replacement of the subscription (events action:'subscribe' / read auto-subscribe). */
  async subscribeEvents(config: EventSubscriptionConfig): Promise<EventsResult> {
    return this.enqueue(async () => {
      this.desired = this.normalizeConfig(config);
      return this.applyDesired(false);
    });
  }

  async status(): Promise<EventsResult> {
    return this.connection.request<EventsResult>({ type: "events", op: "status" }, 15000);
  }

  private normalizeConfig(config: EventSubscriptionConfig): DesiredSubscription {
    const events = new Set<EventKind>(config.events ?? DEFAULT_EVENT_KINDS);
    let entityNear: DesiredSubscription["entityNear"] = null;
    if (config.entityNear) {
      entityNear = {
        radius: config.entityNear.radius ?? 16,
        cooldownTicks: config.entityNear.cooldownTicks ?? 40,
        type: config.entityNear.type,
        hostile: config.entityNear.hostile,
      };
      events.add("entity_near");
    }
    const blockRegions = (config.blockRegions ?? []).map((region) => normalizeRegion(region.from, region.to));
    if (blockRegions.length > 0) {
      events.add("block_change");
    }
    return { events, entityNear, blockRegions };
  }

  /** Reads events, installing the default subscription on first use. */
  async readEvents(query: EventReadQuery = {}): Promise<EventReadResult> {
    if (this.desired === null) {
      this.desired = this.defaultDesired();
      try {
        await this.enqueue(() => this.applyDesired(false));
      } catch {
        // History may still be readable locally; the next watch retries.
      }
    }
    return this.read(query);
  }

  // ------------------------------------------------------------------
  // watch_for
  // ------------------------------------------------------------------

  async watch(condition: WatchCondition, options: WatchOptions): Promise<WatchOutcome> {
    const test = compileCondition(condition);
    if (this.stopped) {
      throw new Error("MCP bridge is shutting down");
    }

    let replay: EventRecord[] = [];
    if (options.since !== undefined) {
      const parsed = this.validateSince(options.since);
      replay = this.buffer.filter((record) => this.seqOf(record) > parsed.seq);
    }

    const waiter = this.registerWaiter(test, options);
    const outcome = outcomeOf(waiter);
    const replayHit = replay.find((record) => {
      try {
        return test(record);
      } catch {
        return false;
      }
    });
    if (replayHit) {
      this.settle(waiter, {
        status: "matched",
        event: replayHit,
        elapsedMs: Date.now() - waiter.startedAt,
        nextCursor: replayHit.cursor,
      });
      return outcome;
    }

    try {
      await this.ensureSubscriptionFor(condition);
    } catch (error) {
      if (!waiter.settled) {
        waiter.settled = true;
        this.waiters.delete(waiter.id);
        clearTimeout(waiter.timer);
        if (waiter.signal && waiter.abortHandler) {
          try {
            waiter.signal.removeEventListener("abort", waiter.abortHandler);
          } catch {
            // ignore
          }
        }
      }
      throw error;
    }
    return outcome;
  }

  private registerWaiter(test: (event: EventRecord) => boolean, options: WatchOptions): Waiter {
    if (this.waiters.size >= MAX_WAITERS) {
      throw new Error(`too many concurrent watchers (max ${MAX_WAITERS}); stop older watches and retry`);
    }
    if (options.signal?.aborted) {
      throw new Error("cancelled before the watch started");
    }
    const id = ++this.waiterSeq;
    let resolveOutcome: (outcome: WatchOutcome) => void = () => {};
    let rejectOutcome: (error: Error) => void = () => {};
    const outcome = new Promise<WatchOutcome>((resolve, reject) => {
      resolveOutcome = resolve;
      rejectOutcome = reject;
    });
    const waiter: Waiter = {
      id,
      test,
      resolve: resolveOutcome,
      reject: rejectOutcome,
      promise: outcome,
      timer: setTimeout(() => {}, 0),
      signal: options.signal,
      startedAt: Date.now(),
      settled: false,
    };
    clearTimeout(waiter.timer);
    waiter.timer = setTimeout(() => {
      if (waiter.settled) {
        return;
      }
      this.settle(waiter, {
        status: "timeout",
        matched: false,
        nextCursor: this.latestCursor(),
        hint:
          "No matching event arrived before the timeout. Pass a cursor from events(action:'read') as `since` to " +
          "replay buffered history, or raise timeoutSeconds.",
      });
    }, options.timeoutMs);
    if (options.signal) {
      waiter.abortHandler = () => {
        if (waiter.settled) {
          return;
        }
        waiter.settled = true;
        this.waiters.delete(waiter.id);
        clearTimeout(waiter.timer);
        waiter.reject(new Error("cancelled by the MCP client"));
      };
      options.signal.addEventListener("abort", waiter.abortHandler, { once: true });
    }
    this.waiters.set(id, waiter);
    return waiter;
  }

  /** Merges the condition's needs into the desired subscription and applies it if changed. */
  private async ensureSubscriptionFor(condition: WatchCondition): Promise<void> {
    return this.enqueue(async () => {
      const base = this.desired ?? this.defaultDesired();
      const merged: DesiredSubscription = {
        events: new Set(base.events),
        entityNear: base.entityNear ? { ...base.entityNear } : null,
        blockRegions: [...base.blockRegions],
      };
      let needsSnapshot = false;
      switch (condition.kind) {
        case "chat":
          merged.events.add("chat");
          break;
        case "health_below":
          merged.events.add("health");
          needsSnapshot = true;
          break;
        case "hurt":
          merged.events.add("hurt");
          break;
        case "death":
          merged.events.add("death");
          break;
        case "entity_near": {
          merged.events.add("entity_near");
          merged.entityNear = {
            radius: condition.radius ?? merged.entityNear?.radius ?? 16,
            cooldownTicks: merged.entityNear?.cooldownTicks ?? 40,
            type: condition.entityType ?? merged.entityNear?.type,
            hostile: condition.hostile ?? merged.entityNear?.hostile,
          };
          needsSnapshot = true;
          break;
        }
        case "player_join":
          merged.events.add("player_join");
          break;
        case "player_leave":
          merged.events.add("player_leave");
          break;
        case "block_change": {
          merged.events.add("block_change");
          const region = normalizeRegion(condition.from, condition.to);
          if (!merged.blockRegions.some((existing) => sameRegion(existing, region))) {
            merged.blockRegions.push(region);
          }
          break;
        }
      }
      const changed = !sameDesired(merged, base);
      this.desired = merged;
      if (changed || !this.applied) {
        await this.applyDesired(needsSnapshot);
      } else if (needsSnapshot) {
        // Re-applying the identical configuration still yields fresh snapshots.
        await this.applyDesired(true);
      }
    });
  }
}

function sameDesired(a: DesiredSubscription, b: DesiredSubscription): boolean {
  if (a.events.size !== b.events.size) {
    return false;
  }
  for (const event of a.events) {
    if (!b.events.has(event)) {
      return false;
    }
  }
  const nearA = a.entityNear;
  const nearB = b.entityNear;
  if ((nearA === null) !== (nearB === null)) {
    return false;
  }
  if (nearA && nearB) {
    if (nearA.radius !== nearB.radius || nearA.cooldownTicks !== nearB.cooldownTicks
      || (nearA.type ?? null) !== (nearB.type ?? null) || (nearA.hostile ?? null) !== (nearB.hostile ?? null)) {
      return false;
    }
  }
  if (a.blockRegions.length !== b.blockRegions.length) {
    return false;
  }
  return a.blockRegions.every((region) => b.blockRegions.some((other) => sameRegion(region, other)));
}

function outcomeOf(waiter: Waiter): Promise<WatchOutcome> {
  return waiter.promise;
}

/** Compiles a watch condition into a predicate; invalid regexes throw immediately. */
export function compileCondition(condition: WatchCondition): (event: EventRecord) => boolean {
  switch (condition.kind) {
    case "chat": {
      if ((condition.substring === undefined) === (condition.regex === undefined)) {
        throw new Error("chat condition needs exactly one of 'substring' or 'regex'");
      }
      let matcher: (text: string) => boolean;
      if (condition.regex !== undefined) {
        const flags = condition.ignoreCase ? "i" : "";
        const pattern = new RegExp(condition.regex, flags);
        matcher = (text) => pattern.test(text);
      } else {
        const needle = condition.ignoreCase
          ? (condition.substring ?? "").toLowerCase()
          : condition.substring ?? "";
        matcher = condition.ignoreCase
          ? (text) => text.toLowerCase().includes(needle)
          : (text) => text.includes(needle);
      }
      const sender = condition.sender?.toLowerCase() ?? null;
      return (event) => {
        if (event.event !== "chat") {
          return false;
        }
        const data = event.data as Partial<ChatEventData>;
        const text = typeof data.content === "string" && data.content
          ? data.content
          : typeof data.text === "string" ? data.text : "";
        if (sender !== null) {
          const name = data.sender?.name?.toLowerCase();
          if (name !== sender) {
            return false;
          }
        }
        return matcher(text);
      };
    }
    case "health_below": {
      const threshold = condition.threshold;
      return (event) => event.event === "health" && Number(event.data.health) < threshold;
    }
    case "hurt":
      return (event) => event.event === "hurt";
    case "death":
      return (event) => event.event === "death";
    case "entity_near": {
      const typeFilter = condition.entityType?.toLowerCase() ?? null;
      const hostile = condition.hostile;
      const radius = condition.radius;
      return (event) => {
        if (event.event !== "entity_near") {
          return false;
        }
        const data = event.data;
        if (typeFilter !== null) {
          const type = String(data.type ?? "").toLowerCase();
          const name = String(data.name ?? "").toLowerCase();
          if (!type.includes(typeFilter) && !name.includes(typeFilter)) {
            return false;
          }
        }
        if (hostile !== undefined && Boolean(data.hostile) !== hostile) {
          return false;
        }
        if (radius !== undefined && Number(data.distance) > radius) {
          return false;
        }
        return true;
      };
    }
    case "player_join":
    case "player_leave": {
      const kind = condition.kind;
      const name = condition.name.toLowerCase();
      return (event) => event.event === kind
        && String(event.data.name ?? "").toLowerCase() === name;
    }
    case "block_change": {
      const region = normalizeRegion(condition.from, condition.to);
      return (event) => {
        if (event.event !== "block_change") {
          return false;
        }
        const data = event.data;
        if (data.reset || Number(data.changeCount) <= 0) {
          return false;
        }
        const eventRegion = normalizeRegion(
          data.from as [number, number, number],
          data.to as [number, number, number],
        );
        return sameRegion(region, eventRegion);
      };
    }
    default:
      throw new Error(`unsupported watch condition: ${(condition as { kind: string }).kind}`);
  }
}
