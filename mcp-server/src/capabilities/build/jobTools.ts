import { z } from "zod";
import type { ModClient } from "../../core/modClient.js";
import { defineTool, type ToolDefinition } from "../../shared/toolkit.js";
import { ensureUsable, errorResult, requireInWorld, textResult } from "../../shared/toolResults.js";

/**
 * Job history and job-control tools. They are separate definition helpers so
 * register.ts can keep the original tool ordering (history sits with the query
 * tools; undo/cancel close the build toolkit).
 */

export function jobHistoryToolDefinitions(mod: ModClient): ToolDefinition[] {
  return [
  defineTool({
    name: "get_job_history",
    title: "Get job history",
    summary: "Recent build/undo/export jobs with status and undo depth.",
    description:
      "Returns recent build, undo and litematic-export jobs (newest first) with status, origin, bbox, placed/skipped counts, " +
      "skip-reason breakdown, warnings and undo depth. Kept in memory (up to 50 entries), cleared when leaving the world.",
    inputSchema: {
      limit: z.number().int().min(1).max(100).optional().describe("Maximum entries (default 20)"),
    },
    async handler(args) {
      try {
        const notReady = await ensureUsable(mod);
        if (notReady) {
          return errorResult(notReady);
        }
        const player = await mod.getPlayerState();
        const worldError = requireInWorld(player);
        if (worldError) {
          return errorResult(worldError);
        }
        return textResult(await mod.getJobHistory(args.limit ?? 20));
      } catch (error) {
        return errorResult((error as Error).message);
      }
    },
  }),
  ];
}

export function jobControlToolDefinitions(mod: ModClient): ToolDefinition[] {
  return [
  defineTool({
    name: "undo_last_job",
    title: "Undo last build",
    summary: "Undo the most recent build, or the last N builds (up to 10).",
    description:
      "Undo the most recent build. Each call pops one entry from the undo history (up to 10 jobs) and returns the " +
      "undone job id, its bounding box, skip reasons, and the remaining depth. Pass count to roll back several " +
      "recent jobs (e.g. one pass of an iterative build) in a single call; it stops at the first partial undo. " +
      "Refused while a job is running, when nothing is undoable, or when the recorded dimension differs from the " +
      "current dimension. Best effort on servers.",
    inputSchema: {
      count: z.number().int().min(1).max(10).optional().describe("How many recent jobs to undo (default 1, max 10)"),
    },
    async handler(args) {
      try {
        const notReady = await ensureUsable(mod);
        if (notReady) {
          return errorResult(notReady);
        }
        const count = args.count ?? 1;
        const undos: Array<Record<string, unknown>> = [];
        let stopError: string | null = null;
        for (let index = 0; index < count; index++) {
          try {
            const result = await mod.undo(180000);
            undos.push(result as unknown as Record<string, unknown>);
            if (result.partial) {
              break;
            }
          } catch (error) {
            if (undos.length === 0) {
              throw error;
            }
            // Partial batch: keep the successful undos and explain why the loop stopped.
            stopError = (error as Error).message;
            break;
          }
        }
        const last = undos[undos.length - 1] as Record<string, unknown> | undefined;
        const response: Record<string, unknown> =
          count === 1 ? { ...undos[0] } : { undos, count: undos.length };
        if (count === 1 && last?.partial) {
          response.hint =
            "Some restores were skipped or the undo was cancelled; the record is retained. Retry undo_last_job or inspect get_job_history.";
        } else if (count === 1 && Object.keys((last?.skipReasons as Record<string, number>) ?? {}).length > 0) {
          response.hint = "No-op restores are counted as skipped and do not indicate a failure.";
        } else if (count > 1 && undos.length < count) {
          response.hint = stopError
            ? `Stopped after ${undos.length} undo(s): ${stopError}`
            : `Stopped after ${undos.length} undo(s): the last one was partial.`;
        }
        return textResult(response);
      } catch (error) {
        return errorResult((error as Error).message);
      }
    },
  }),

  defineTool({
    name: "cancel_job",
    title: "Cancel build job",
    summary: "Cancel the running build job and clear queued jobs.",
    description: "Stops the active build job (and clears queued jobs). Omit jobId to cancel whatever is running.",
    inputSchema: {
      jobId: z
        .string()
        .optional()
        .describe("Cancel only this queued job id (from get_job_history/get_player_state); omit to cancel the running job and clear the queue"),
    },
    async handler(args) {
      try {
        const notReady = await ensureUsable(mod);
        if (notReady) {
          return errorResult(notReady);
        }
        const ok = await mod.cancel(args.jobId);
        return textResult({ cancelled: ok });
      } catch (error) {
        return errorResult((error as Error).message);
      }
    },
  }),
  ];
}
