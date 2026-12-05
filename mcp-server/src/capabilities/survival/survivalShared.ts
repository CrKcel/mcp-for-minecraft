import { z } from "zod";

/** Milliseconds per game tick; sustained ops convert their tick budget into an RPC timeout. */
export const TICK_MS = 50;

/** Raw index into the active container menu, or semantic player-inventory slot. */
export const slotRef = z
  .union([
    z.number().int().min(0).describe("Raw menu slot index"),
    z.object({
      container: z.enum(["hotbar", "main", "armor", "offhand", "craft"]).describe("Player inventory section"),
      index: z.number().int().min(0).max(26).optional().describe("Index in section"),
    }),
  ])
  .describe("Raw slot index or {container, index}");

/** Entity uuid from query_entities, or the nearest entity matching a type/name substring. */
export const entityRef = z
  .object({
    entity: z.string().optional().describe("target entity uuid from query_entities"),
    type: z
      .string()
      .optional()
      .describe("substring matched against entity type id or name; nearest match is used"),
  })
  .describe("target: entity uuid or type filter (one of them)");

/** RPC timeout for a task that runs for `ticks` game ticks (plus connection slack). */
export function timeoutForTicks(ticks: number | undefined, fallbackTicks: number): number {
  return (ticks ?? fallbackTicks) * TICK_MS + 10000;
}
