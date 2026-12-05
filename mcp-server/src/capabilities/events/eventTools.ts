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

const regionSchema = z.object({
  id: z.string().optional().describe("Optional region id"),
  from: triple.describe("Start [x,y,z]"),
  to: triple.describe("End [x,y,z]"),
});

const conditionSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("chat"),
    substring: z.string().optional().describe("Plain text match"),
    regex: z.string().optional().describe("Regex match"),
    sender: z.string().optional().describe("Player name filter"),
    ignoreCase: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal("health_below"),
    threshold: z.number().describe("Triggers when health < threshold"),
  }),
  z.object({ kind: z.literal("hurt") }),
  z.object({ kind: z.literal("death") }),
  z.object({
    kind: z.literal("entity_near"),
    entityType: z.string().optional().describe("Entity type/name substring"),
    hostile: z.boolean().optional().describe("Filter hostile mobs"),
    radius: z.number().min(1).max(96).optional(),
  }),
  z.object({ kind: z.literal("player_join"), name: z.string().describe("Player name") }),
  z.object({ kind: z.literal("player_leave"), name: z.string().describe("Player name") }),
  z.object({
    kind: z.literal("block_change"),
    from: triple,
    to: triple,
  }),
]);

export function eventToolDefinitions(mod: ModClient): ToolDefinition[] {
  return [
    defineTool({
      name: "events",
      title: "Read or subscribe to game events",
      summary: "Incremental read of chat/vitals/presence/proximity/block events, or configure subscriptions.",
      description:
        "Read buffered game events incrementally (action:'read', default; pass nextCursor as since, or types:['chat'] for chat) " +
        "or replace the event subscription config (action:'subscribe'; omit args to reset defaults, events:[] to disable).",
      inputSchema: {
        action: z.enum(["read", "subscribe"]).optional().describe("Action (default read)"),
        since: z.string().optional().describe("read: cursor from previous call"),
        types: z.array(eventKindSchema).optional().describe("read: filter event kinds (e.g. ['chat'])"),
        limit: z.number().int().min(1).max(200).optional().describe("read: max events (default 50)"),
        events: z.array(eventKindSchema).optional().describe("subscribe: event kinds (omit = defaults; [] = none)"),
        entityNear: z
          .object({
            radius: z.number().min(1).max(96).optional(),
            type: z.string().optional().describe("Entity type/name substring"),
            hostile: z.boolean().optional(),
            cooldownTicks: z.number().int().min(0).max(200).optional().describe("Re-entry cooldown (default 40)"),
          })
          .nullable()
          .optional()
          .describe("subscribe: enable entity_near radar"),
        blockRegions: z
          .array(regionSchema)
          .max(4)
          .optional()
          .describe("subscribe: enable block_change watching (max 4 regions)"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          const action = args.action ?? "read";
          if (action === "subscribe") {
            const result = await mod.subscribeEvents({
              events: args.events,
              entityNear: args.entityNear,
              blockRegions: args.blockRegions,
            });
            return textResult(result);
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
        "Wait once for the first event matching `condition` (auto-subscribes as needed). " +
        'Returns {status:"matched", event, nextCursor} or {status:"timeout"}.',
      inputSchema: {
        condition: conditionSchema,
        since: z.string().optional().describe("Replay events after this cursor before waiting"),
        timeoutSeconds: z.number().min(0.1).max(300).optional().describe("Wait timeout in seconds (default 30)"),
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
