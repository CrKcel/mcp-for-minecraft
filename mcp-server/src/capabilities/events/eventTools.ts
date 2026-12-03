import { z } from "zod";
import type { ModClient } from "../../core/modClient.js";
import type { WatchCondition } from "../../core/bridge/events.js";
import { defineTool, type ToolCallContext, type ToolDefinition } from "../../shared/toolkit.js";
import { ensureUsable, errorResult, textResult } from "../../shared/toolResults.js";
import { EVENT_KINDS } from "../../core/protocol.js";

/**
 * Reactive tools: the subscription configuration, cursor-based event reads and
 * the one-shot watch_for waiting primitive. The mod only collects what is
 * subscribed; history, cursors and condition matching live in the MCP server's
 * EventHub. Disclosure matches the build toolkit (in-world, all game modes).
 */

const triple = z.tuple([z.number().int(), z.number().int(), z.number().int()]);

const eventKindSchema = z.enum(EVENT_KINDS);

const regionSchema = z
  .object({
    id: z.string().optional().describe("region id (generated as region1, region2… when omitted)"),
    from: triple.describe("first corner [x, y, z], inclusive"),
    to: triple.describe("opposite corner [x, y, z], inclusive"),
  })
  .describe("watched block region; corners are normalized automatically");

const conditionSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("chat"),
    substring: z.string().optional().describe("plain substring to match (one of substring/regex)"),
    regex: z.string().optional().describe("regular expression, compiled without the g flag"),
    sender: z.string().optional().describe("only messages from this player name"),
    ignoreCase: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal("health_below"),
    threshold: z.number().describe("matches when health < threshold (a death's 0 health also matches)"),
  }),
  z.object({ kind: z.literal("hurt") }),
  z.object({ kind: z.literal("death") }),
  z.object({
    kind: z.literal("entity_near"),
    entityType: z.string().optional().describe("substring of the entity type id or name"),
    hostile: z.boolean().optional().describe("true = only hostile mobs, false = only non-hostile"),
    radius: z.number().min(1).max(96).optional(),
  }),
  z.object({ kind: z.literal("player_join"), name: z.string().describe("player name, case-insensitive") }),
  z.object({ kind: z.literal("player_leave"), name: z.string().describe("player name, case-insensitive") }),
  z.object({
    kind: z.literal("block_change"),
    from: triple,
    to: triple,
  }),
]);

export function eventToolDefinitions(mod: ModClient): ToolDefinition[] {
  return [
    defineTool({
      name: "subscribe_events",
      title: "Subscribe to game events",
      summary: "Configure which game events the mod collects (full replacement; no args = defaults).",
      description:
        "Configures the game-event stream that read_events/watch_for consume. This is a FULL replacement: " +
        "omitted sections fall back to the defaults, so call it with no arguments to reset. Defaults: chat, " +
        "system, health, hurt, death, player_join, player_leave, world_join, world_leave. entity_near and " +
        "block_change are opt-in: pass entityNear for a proximity radar (radius ≤96) and/or blockRegions " +
        "(at most 4 regions, ≤4096 blocks total, 10-tick polling diff). Events are kept in the MCP server's " +
        "bounded buffer (1000); the mod does not store history. Pass events: [] with no entityNear/blockRegions " +
        "to disable collection entirely.",
      inputSchema: {
        events: z
          .array(eventKindSchema)
          .optional()
          .describe("event kinds to collect (omitted = defaults; empty array = none)"),
        entityNear: z
          .object({
            radius: z.number().min(1).max(96).optional(),
            type: z.string().optional().describe("substring of the entity type id or name"),
            hostile: z.boolean().optional(),
            cooldownTicks: z.number().int().min(0).max(200).optional().describe("re-entry cooldown (default 40)"),
          })
          .nullable()
          .optional()
          .describe("entity proximity radar config; enables the entity_near event"),
        blockRegions: z
          .array(regionSchema)
          .max(4)
          .optional()
          .describe("block regions to diff (enables the block_change event)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const result = await mod.subscribeEvents({
            events: args.events,
            entityNear: args.entityNear,
            blockRegions: args.blockRegions,
          });
          return textResult(result);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "read_events",
      title: "Read buffered game events",
      summary: "Cursor-based incremental read of chat, vitals, presence, proximity and block events.",
      description:
        "Reads the MCP server's bounded event buffer (newest 1000). Pass nextCursor from a previous call as " +
        "`since` (exclusive) to incrementally fetch new events; omit `since` to read the most recent matching " +
        "events. `types` filters event kinds. The result reports `nextCursor` (a watermark past scanned events), " +
        "`continuous:false` plus `gaps` when events were lost (reconnects create a new stream; buffer overflow " +
        "drops the oldest), and `streamReset:true` when the given cursor predates a reconnect — then read again " +
        "without `since`. Installs the default subscription on first use.",
      inputSchema: {
        since: z.string().optional().describe("cursor from a previous result; returns strictly newer events"),
        types: z.array(eventKindSchema).optional().describe("only these event kinds"),
        limit: z.number().int().min(1).max(200).optional().describe("max events (default 50)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const result = await mod.readEvents({ since: args.since, types: args.types, limit: args.limit });
          return textResult(result);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "watch_for",
      title: "Wait for one game event",
      summary: "One-shot wait: hurt, death, health threshold, chat match, player presence, entity approach or block change.",
      description:
        "Waits ONCE for the first event matching `condition`, then returns it — the reactive primitive behind " +
        "“run away when hurt”, “reply when X speaks”, “alert when a zombie approaches”. By default only future " +
        "events count; pass a cursor from read_events as `since` to replay buffered history first. The needed " +
        "collection (event kinds, proximity radar, block regions) is merged into the subscription automatically; " +
        "health_below and entity_near force an immediate snapshot so an already-true condition completes at " +
        "once. Returns {status:\"matched\", event, nextCursor} or {status:\"timeout\"} (a normal result); bridge " +
        "loss, leaving the world, client cancellation and stale cursors are errors. Times out after " +
        "`timeoutSeconds` (default 30).",
      inputSchema: {
        condition: conditionSchema,
        since: z.string().optional().describe("cursor to replay from; only events after it are considered"),
        timeoutSeconds: z.number().min(0.1).max(300).optional().describe("default 30, max 300"),
      },
      async handler(args, context?: ToolCallContext) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const timeoutMs = Math.round(Math.min(Math.max(args.timeoutSeconds ?? 30, 0.1), 300) * 1000);
          const outcome = await mod.watchFor(args.condition as WatchCondition, {
            since: args.since,
            timeoutMs,
            signal: context?.signal,
          });
          return textResult(outcome);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),
  ];
}
