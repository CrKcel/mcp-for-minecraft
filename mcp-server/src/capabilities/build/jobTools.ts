import { z } from "zod";
import type { ModClient } from "../../core/modClient.js";
import { defineTool, type ToolDefinition } from "../../shared/toolkit.js";
import { ensureUsable, errorResult, requireInWorld, textResult } from "../../shared/toolResults.js";

/**
 * Unified build job management tool: inspect recent job history, undo recent
 * builds, or cancel active/queued jobs.
 */
export function jobToolDefinitions(mod: ModClient): ToolDefinition[] {
  return [
    defineTool({
      name: "manage_jobs",
      title: "Manage build jobs",
      audience: "creative",
      summary: "Inspect recent build/undo/export jobs, undo up to 10 recent builds, or cancel active/queued jobs.",
      description:
        "Manage build jobs: list recent job history and undo depth (action:'history'), undo recent builds (action:'undo'), or cancel active/queued jobs (action:'cancel').",
      inputSchema: {
        action: z.enum(["history", "undo", "cancel"]).describe("Job action"),
        limit: z.number().int().min(1).max(100).optional().describe("history: max entries (default 20)"),
        count: z.number().int().min(1).max(10).optional().describe("undo: jobs to undo (default 1, max 10)"),
        jobId: z
          .string()
          .optional()
          .describe("cancel: queued job id to cancel; omit to cancel active job and queue"),
      },
      async handler(args) {
        try {
          const notReady = await ensureUsable(mod);
          if (notReady) {
            return errorResult(notReady);
          }
          if (args.action === "history") {
            const player = await mod.getPlayerState();
            const worldError = requireInWorld(player);
            if (worldError) {
              return errorResult(worldError);
            }
            return textResult(await mod.getJobHistory(args.limit ?? 20));
          }
          if (args.action === "cancel") {
            const ok = await mod.cancel(args.jobId);
            return textResult({ cancelled: ok });
          }
          // undo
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
              "Some restores were skipped or the undo was cancelled; the record is retained. Retry manage_jobs(action:'undo') or inspect manage_jobs(action:'history').";
          } else if (
            count === 1 &&
            Object.keys((last?.skipReasons as Record<string, number>) ?? {}).length > 0
          ) {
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
  ];
}
