import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dryRunWarnings, playerOverlap, summarizeOps } from "./diagnostics.js";
import { writeHtmlPreview } from "./htmlPreview.js";
import type { ModClient } from "../../core/modClient.js";
import { renderIsometric } from "./preview/render.js";
import type { SandboxResult } from "./sandbox.js";
import { errorResult, textResult } from "../../shared/toolResults.js";
import type { Op, Palette } from "../../core/domain.js";
import type { BlockQueryResult, ClientSyncResult, PlayerState } from "../../core/protocol.js";
import { autoStateHint, boundsFromCorners, compactToOps, decorSummary, expandBounds } from "./helpers.js";

/** Writes a preview PNG to a temp file so clients without inline-image support can open it. */
function writePreviewFile(png: Buffer, view: string): string {
  const dir = join(tmpdir(), "mcp-for-minecraft-preview");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `preview-${Date.now()}-${view}.png`);
  writeFileSync(file, png);
  return file;
}

/**
 * Waits for the client to resume ticking and load the chunk around the job so a
 * follow-up screenshot does not show the pre-build world. Best effort: an old
 * bridge (or a minimized client) must not turn a finished build into an error.
 */
async function syncAfterJob(
  mod: ModClient,
  bbox: { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number } | null | undefined,
): Promise<ClientSyncResult | null> {
  if (typeof mod.clientSync !== "function") {
    return null;
  }
  const pos: [number, number, number] | undefined = bbox
    ? [
        Math.floor((bbox.minX + bbox.maxX + 1) / 2),
        Math.floor(bbox.minY),
        Math.floor((bbox.minZ + bbox.maxZ + 1) / 2),
      ]
    : undefined;
  try {
    return await mod.clientSync({ pos, ticks: 6 });
  } catch {
    return null;
  }
}

const SKIP_HINTS: Record<string, string> = {
  out_of_world: "Some blocks were outside the world height range.",
  noop: "Some blocks were already in the target state.",
  rejected: "Some placements were rejected by the game (collision, protection, or invalid state).",
  not_in_world: "Placement is not available in the current world/state.",
};

interface BuildDeliveryOptions {
  mod: ModClient;
  player: PlayerState;
  palette: Palette;
  result: SandboxResult;
  worldMeta?: Record<string, unknown>;
  sampleWarnings: string[];
  dryRun?: boolean;
  preview?: {
    size?: number;
    view?: "iso" | "front" | "back" | "east" | "west" | "top";
    yaw?: number;
    html?: boolean;
    focus?: { from: [number, number, number]; to: [number, number, number] };
    context?: boolean;
    contextRadius?: number;
  };
  jobTimeoutSeconds?: number;
  exportLitematic?: boolean;
  litematicName?: string;
  /** Full job details (samples, logs, worldSample) instead of the compact default. */
  verbose?: boolean;
  extraHints?: string[];
  extraResponse?: Record<string, unknown>;
}

export async function deliverBuildResult(options: BuildDeliveryOptions): Promise<CallToolResult> {
  const {
    mod,
    player,
    palette,
    result,
    worldMeta,
    sampleWarnings,
    dryRun,
    preview,
    jobTimeoutSeconds,
    exportLitematic,
    litematicName,
    verbose = false,
    extraHints = [],
    extraResponse = {},
  } = options;

  const summary = summarizeOps(
    result.ops,
    result.stats.duplicateWrites,
    result.stats.internalOverwrites,
  );
  const overlap = playerOverlap(result.bbox, player, result.ops);
  const warnings = [
    ...dryRunWarnings(summary, overlap),
    ...sampleWarnings,
    ...(result.autoState?.warnings ?? []),
  ];
  const decor = decorSummary(result.dataOps, result.entityOps);
  const compactDecor = {
    dataOps: decor.dataOps,
    entityOps: decor.entityOps,
    entityTypes: decor.entityTypes,
  };
  const autoHint = autoStateHint(result.autoState);

  /** Op-count fields every build response shares. */
  const summaryFields = {
    blocks: summary.blocks,
    nonAir: summary.nonAir,
    air: summary.air,
    counts: summary.counts,
    distinct: summary.distinct,
    duplicateWrites: summary.duplicateWrites,
    internalOverwrites: summary.internalOverwrites,
  };
  /** Sandbox provenance every build response shares. */
  const provenance = {
    worldSample: worldMeta,
    origin: result.origin,
    anchorApplied: result.anchorApplied,
    bbox: result.bbox,
    playerBlock: result.playerBlock,
    playerOverlap: overlap,
    decor,
    autoState: result.autoState,
    logs: result.logs,
  };

  const attachHints = (response: Record<string, unknown>, hints: string[]): Record<string, unknown> => {
    if (hints.length > 0) {
      response.hint = hints.join(" ");
    }
    return response;
  };

  const pushAnchorHint = (hints: string[], noun: "builds" | "exports"): void => {
    if (result.anchorApplied) {
      return;
    }
    hints.push(
      noun === "builds"
        ? "No anchor was provided; b.origin() is a snapshot of the player position at script start. " +
          "Pass anchor for reproducible builds."
        : "No anchor was provided; b.origin() was the player position snapshot at script start. " +
          "Pass anchor for reproducible exports.",
    );
  };

  if (result.error) {
    return textResult({
      dryRun: Boolean(dryRun),
      ...extraResponse,
      error: result.error,
      errorLocation: result.errorLocation,
      errorStack: result.errorStack,
      ...summaryFields,
      ...provenance,
      warnings: [...warnings, "The script threw; no blocks or decorations were placed.", ...extraHints],
      hint: "Fix the script error and retry.",
    });
  }
  if (result.ops.length === 0 && result.dataOps.length === 0 && result.entityOps.length === 0) {
    const response: Record<string, unknown> = {
      ...extraResponse,
      message: "The script produced no blocks or decorations.",
      origin: result.origin,
      anchorApplied: result.anchorApplied,
      bbox: result.bbox,
      playerBlock: result.playerBlock,
      worldSample: worldMeta,
      stats: result.stats,
      autoState: result.autoState,
      logs: result.logs,
    };
    return textResult(attachHints(response, [...extraHints]));
  }
  if (preview) {
    const previewView = preview.view ?? "iso";
    const previewFocus = preview.focus
      ? boundsFromCorners(preview.focus.from, preview.focus.to)
      : undefined;
    if (result.ops.length === 0) {
      return textResult({
        preview: true,
        ...extraResponse,
        blocks: 0,
        decor,
        autoState: result.autoState,
        origin: result.origin,
        anchorApplied: result.anchorApplied,
        bbox: result.bbox,
        playerBlock: result.playerBlock,
        worldSample: worldMeta,
        logs: result.logs,
        hint:
          "This script only produced block-entity/entity decorations. The isometric preview renders blocks only; " +
          "re-run with mode:\"place\" to place them, then verify with capture_view, query_blocks includeData or query_entities.",
      });
    }
    let contextOps: Op[] | undefined;
    let contextMeta: Record<string, unknown> | undefined;
    const previewHints: string[] = [...extraHints];
    if (preview.context) {
      const contextBase = previewFocus ?? result.bbox;
      if (!contextBase) {
        previewHints.push("previewContext was requested but the build has no bounds to sample around.");
      } else {
        const region = expandBounds(contextBase, preview.contextRadius ?? 4);
        try {
          const sampled = (await mod.worldQuery({
            kind: "blocks",
            from: [region.minX, region.minY, region.minZ],
            to: [region.maxX, region.maxY, region.maxZ],
            skipAir: true,
            compact: true,
            limit: 100_000,
          })) as BlockQueryResult;
          contextOps = compactToOps(sampled);
          contextMeta = {
            from: [region.minX, region.minY, region.minZ],
            to: [region.maxX, region.maxY, region.maxZ],
            blocks: contextOps.length,
            truncated: sampled.truncated,
          };
          if (sampled.truncated) {
            previewHints.push(
              "Preview context was truncated; narrow previewFocus or reduce previewContextRadius.",
            );
          }
          if (sampled.unloadedChunks > 0) {
            previewHints.push(
              `${sampled.unloadedChunks} unloaded chunk(s) were skipped in the preview context.`,
            );
          }
        } catch (error) {
          contextMeta = { error: (error as Error).message };
          previewHints.push(`Preview context could not be read: ${(error as Error).message}`);
        }
      }
    }
    const rendered = renderIsometric(result.ops, palette, {
      size: preview.size ?? 768,
      view: previewView,
      yaw: preview.yaw,
      focus: previewFocus,
      contextOps,
    });
    const previewFile = writePreviewFile(rendered.png, String(rendered.view));
    const htmlPreview = preview.html
      ? writeHtmlPreview(result.ops, palette, { focus: previewFocus, contextOps })
      : null;
    const response: Record<string, unknown> = {
      preview: true,
      ...extraResponse,
      ...summaryFields,
      worldSample: verbose ? worldMeta : undefined,
      strategy: player.strategy,
      origin: result.origin,
      anchorApplied: result.anchorApplied,
      bbox: result.bbox,
      playerBlock: result.playerBlock,
      playerOverlap: overlap,
      decor: verbose ? decor : compactDecor,
      autoState: result.autoState,
      previewFocus: previewFocus ?? null,
      previewContext: contextMeta ?? null,
      warnings,
      image: {
        view: rendered.view,
        yaw: rendered.yawUsed,
        width: rendered.width,
        height: rendered.height,
        scale: rendered.scale,
        visibleBlocks: rendered.visibleBlocks,
        totalBlocks: rendered.totalBlocks,
        contextBlocks: rendered.contextBlocks,
        file: previewFile,
      },
      htmlPreview,
      logs: verbose ? result.logs : undefined,
    };
    const hints: string[] = [
      "This is a preview; no blocks were placed. Re-run with mode:\"place\" to build.",
      `Preview PNG written to ${previewFile}.`,
      ...previewHints,
    ];
    if (autoHint) {
      hints.push(autoHint);
    }
    if (decor.dataOps > 0 || decor.entityOps > 0) {
      hints.push(
        `Preview renders blocks only; ${decor.dataOps} block-entity op(s) and ${decor.entityOps} entity op(s) ` +
          "are not shown. Use capture_view after placing to inspect them.",
      );
    }
    if (preview.html) {
      hints.push(
        htmlPreview
          ? `Open ${htmlPreview.path} in a browser for an interactive three.js view.`
          : "HTML preview requested but vendor/three.iife.js is unavailable; run npm run build:vendor.",
      );
    }
    pushAnchorHint(hints, "builds");
    attachHints(response, hints);
    return {
      content: [
        { type: "image" as const, data: rendered.png.toString("base64"), mimeType: "image/png" },
        { type: "text" as const, text: JSON.stringify(response, null, 2) },
      ],
    };
  }
  if (dryRun) {
    const response: Record<string, unknown> = {
      dryRun: true,
      ...extraResponse,
      ...summaryFields,
      worldSample: worldMeta,
      maxOps: result.stats.maxOps,
      opsUsed: result.stats.ops,
      opsHeadroom: result.stats.maxOps - result.stats.ops,
      strategy: player.strategy,
      origin: result.origin,
      anchorApplied: result.anchorApplied,
      bbox: result.bbox,
      playerBlock: result.playerBlock,
      playerOverlap: overlap,
      decor: verbose ? decor : compactDecor,
      autoState: result.autoState,
      warnings,
      sample: verbose ? result.ops.slice(0, 10) : undefined,
      logs: verbose ? result.logs : undefined,
    };
    const hints: string[] = [...extraHints];
    pushAnchorHint(hints, "builds");
    hints.push(
      "Dry-run checks block ids only. Property validity and decoration NBT/entity ids are confirmed by the game " +
        "on submission; use query_blocks first to inspect existing blocks.",
    );
    if (autoHint) {
      hints.push(autoHint);
    }
    return textResult(attachHints(response, hints));
  }

  const canPlace = player.strategy === "direct" || player.strategy === "command";
  if (exportLitematic || !canPlace) {
    const reason = exportLitematic ? "requested" : "no_permission";
    let exported;
    try {
      exported = await mod.exportLitematic(
        { ops: result.ops, dataOps: result.dataOps, entityOps: result.entityOps },
        { name: litematicName },
        (jobTimeoutSeconds ?? 120) * 1000,
      );
    } catch (error) {
      return errorResult(`Litematic export failed: ${(error as Error).message}`);
    }
    const exportWarnings = [...new Set([...warnings, ...(exported.warnings ?? [])])];
    const response: Record<string, unknown> = {
      exported: true,
      exportReason: reason,
      litematic: {
        name: exported.name,
        file: exported.file,
        bytes: exported.bytes,
        blocks: exported.blocks,
        nonAir: exported.nonAir,
        tileEntities: exported.tileEntities,
        entities: exported.entities,
        paletteSize: exported.paletteSize,
        size: [exported.sizeX, exported.sizeY, exported.sizeZ],
        origin: exported.origin,
        bbox: exported.bbox,
        litematicaInstalled: exported.litematica,
        projectionLoaded: exported.projectionLoaded,
        ...(exported.projectionNote ? { projectionNote: exported.projectionNote } : {}),
      },
      ...extraResponse,
      blocks: summary.blocks,
      nonAir: summary.nonAir,
      air: summary.air,
      counts: summary.counts,
      distinct: summary.distinct,
      strategy: player.strategy,
      origin: result.origin,
      anchorApplied: result.anchorApplied,
      bbox: result.bbox,
      playerBlock: result.playerBlock,
      playerOverlap: overlap,
      decor: verbose ? decor : compactDecor,
      autoState: result.autoState,
      worldSample: verbose ? worldMeta : undefined,
      warnings: exportWarnings,
      logs: verbose ? result.logs : undefined,
    };
    const hints: string[] = [...extraHints];
    if (reason === "no_permission") {
      hints.push(
        "The game reports no build permission (strategy \"none\": multiplayer without op level 2), so no blocks were placed. " +
          "The structure was exported as a Litematica (投影) projection file instead.",
      );
    } else {
      hints.push("The structure was exported as a Litematica (投影) projection file; nothing was placed in the world.");
    }
    if (exported.projectionLoaded) {
      hints.push(
        "The projection is already loaded in Litematica at its intended position " +
          `(${exported.origin.join(", ")}); enable Litematica rendering to preview it in-world.`,
      );
    } else if (exported.litematica) {
      hints.push(
        "Litematica is installed but the projection was not loaded automatically " +
          `(${exported.projectionNote ?? "unknown reason"}); open the Litematica Load Schematics menu and select ${exported.name}.`,
      );
    } else {
      hints.push(
        "Litematica is not installed in this game instance. Install it (with Malilib) and load " +
          `${exported.file} from the Load Schematics menu, or copy that file to another instance. ` +
          "The player can then preview it, paste it in creative, or build it by hand/printer.",
      );
    }
    if ((exported.invalid ?? 0) > 0) {
      hints.push(`${exported.invalid} invalid block entries were dropped.`);
    }
    if (decor.entityOps > 0) {
      hints.push(`${decor.entityOps} decoration entities are included in the projection file.`);
    }
    pushAnchorHint(hints, "exports");
    hints.push(...exportWarnings);
    return textResult(attachHints(response, hints));
  }

  if (player.strategy === "command" && result.entityOps.length > 0) {
    return errorResult(
      "Decoration entities (item frames, armor stands, paintings, …) require the direct singleplayer strategy. " +
        "Run the script in a singleplayer world, move the entity part to run_command /summon, " +
        'or use mode:"export" to export the whole structure (entities included) as a projection file.',
    );
  }
  const job = await mod.runJob(
    { ops: result.ops, dataOps: result.dataOps, entityOps: result.entityOps },
    (jobTimeoutSeconds ?? 120) * 1000,
    { origin: result.origin, bbox: result.bbox },
  );
  // Wait for the client to resume ticking and load the chunks around the build,
  // so a follow-up capture_view does not show the pre-build world.
  const clientSync = job.status === "done" ? await syncAfterJob(mod, job.bbox ?? result.bbox) : null;
  const mergedWarnings = [...new Set([...warnings, ...(job.warnings ?? [])])];
  const invalidTotal = (job.invalid ?? 0) + (job.invalidData ?? 0) + (job.invalidEntities ?? 0);
  const response: Record<string, unknown> = {
    ...job,
    ...extraResponse,
    requestedBlocks: result.ops.length,
    changed: job.placed ?? 0,
    noop: job.skipReasons?.noop ?? 0,
    invalid: invalidTotal,
    decor: verbose ? decor : compactDecor,
    autoState: result.autoState,
    origin: job.origin ?? result.origin,
    anchorApplied: result.anchorApplied,
    bbox: job.bbox ?? result.bbox,
    playerBlock: result.playerBlock,
    worldSample: verbose ? worldMeta : undefined,
    warnings: mergedWarnings,
    clientSynced: clientSync?.clientSynced ?? null,
    clientSync: clientSync ?? undefined,
    skippedSamples: verbose ? job.skippedSamples : undefined,
    invalidSamples: verbose ? job.invalidSamples : undefined,
    invalidDataSamples: verbose ? job.invalidDataSamples : undefined,
    invalidEntitySamples: verbose ? job.invalidEntitySamples : undefined,
    logs: verbose ? result.logs : undefined,
    summary: {
      changed: job.placed ?? 0,
      placed: job.placed ?? 0,
      skipped: job.skipped ?? 0,
      noop: job.skipReasons?.noop ?? 0,
      invalid: invalidTotal,
      warnings: mergedWarnings.length,
      clientSynced: clientSync?.clientSynced ?? null,
    },
  };
  const hints: string[] = [...extraHints];
  if (autoHint) {
    hints.push(autoHint);
  }
  if (job.status === "running") {
    hints.push("Placement continues in-game. Call get_status to follow progress; call cancel_job to stop.");
  } else if (clientSync && !clientSync.clientSynced) {
    hints.push(
      clientSync.note ??
        "The game client did not finish resuming after the build; press Esc to leave the pause menu or click the " +
          "Minecraft window, then retry capture_view.",
    );
  }
  for (const [reason, count] of Object.entries(job.skipReasons ?? {})) {
    const explanation = SKIP_HINTS[reason];
    if (explanation && count > 0) {
      hints.push(`${count} × ${reason}: ${explanation}`);
    }
  }
  if ((job.unverified ?? 0) > 0) {
    hints.push(
      `${job.unverified} blocks were sent via commands and cannot be verified per-block; use query_blocks to confirm.`,
    );
  }
  if ((job.invalid ?? 0) > 0) {
    const samples = verbose && job.invalidSamples?.length ? ` (e.g. ${job.invalidSamples.join(", ")})` : "";
    hints.push(`${job.invalid} invalid block entries were dropped${samples}.`);
  }
  if ((job.invalidData ?? 0) > 0) {
    const samples = verbose && job.invalidDataSamples?.length ? ` (e.g. ${job.invalidDataSamples.join(", ")})` : "";
    hints.push(`${job.invalidData} invalid block-entity entries were dropped${samples}.`);
  }
  if ((job.invalidEntities ?? 0) > 0) {
    const samples =
      verbose && job.invalidEntitySamples?.length ? ` (e.g. ${job.invalidEntitySamples.join(", ")})` : "";
    hints.push(`${job.invalidEntities} invalid entity entries were dropped${samples}.`);
  }
  if (job.viewMayBeStale) {
    hints.push(
      "Placement finished while the game was paused or unfocused and focus-loss pause suppression did not apply. " +
        "Verify with query_blocks or focus the game window before capture_view.",
    );
  }
  pushAnchorHint(hints, "builds");
  hints.push(...mergedWarnings);
  return textResult(attachHints(response, hints));
}
