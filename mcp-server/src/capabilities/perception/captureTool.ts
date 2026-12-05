import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  computeFraming,
  computeInsideFraming,
  nextInsideCorner,
  type ExteriorViewDirection,
  type FramingResult,
  type InsideCorner,
} from "../build/framing.js";
import type { ModClient } from "../../core/modClient.js";
import { defineTool, type ToolDefinition } from "../../shared/toolkit.js";
import { ensureUsable, errorResult } from "../../shared/toolResults.js";
import type { Bounds } from "../../core/domain.js";
import type { ClientSyncResult, PlayerState, ScreenshotResult } from "../../core/protocol.js";
import { boundsFromCorners, fitMultiViewSize } from "../build/helpers.js";

/** Camera distance that stays comfortably inside the client's loaded chunk radius. */
function maxCameraDistance(player: PlayerState): number {
  const renderDistance = player.renderDistance ?? 12;
  return Math.max(24, (renderDistance - 1) * 16);
}

/**
 * Best-effort client sync before a capture: clears the pause screen and waits a
 * few ticks so the client has processed recent block updates. A sync failure
 * never aborts the capture; the screenshot result still reports camera state.
 */
async function syncClient(
  mod: ModClient,
  pos: [number, number, number],
  ticks: number,
): Promise<ClientSyncResult | null> {
  if (ticks <= 0) {
    return null;
  }
  try {
    return await mod.clientSync({
      pos: [Math.floor(pos[0]), Math.floor(pos[1]), Math.floor(pos[2])],
      ticks,
    });
  } catch {
    return null;
  }
}

interface InsideRetryOptions {
  corner: InsideCorner;
  inset: number;
  eyeHeight?: number;
  player: [number, number, number];
}

/**
 * Shared interior-camera retry: while the camera sits inside a solid block, the
 * shot is retaken with a larger inset (or, after two attempts, from the next
 * interior corner). Used by both framing and multi captures.
 */
async function captureInsideRetry(
  bounds: Bounds,
  framing: FramingResult,
  options: InsideRetryOptions,
  take: (framing: FramingResult) => Promise<ScreenshotResult>,
): Promise<{ shot: ScreenshotResult; attempts: number; framing: FramingResult; corner: InsideCorner; inset: number }> {
  let current = framing;
  let corner = options.corner;
  let inset = options.inset;
  let attempts = 0;
  let shot = await take(current);
  while (shot.camera.inSolid && attempts < 2) {
    attempts++;
    if (attempts === 2 && current.corner) {
      corner = nextInsideCorner(current.corner);
      inset = options.inset;
    } else {
      inset += 0.75;
    }
    current = computeInsideFraming(bounds, {
      corner,
      inset,
      eyeHeight: options.eyeHeight,
      player: options.player,
    });
    shot = await take(current);
  }
  return { shot, attempts, framing: current, corner, inset };
}

export function captureToolDefinitions(mod: ModClient): ToolDefinition[] {
  return [
  defineTool({
    name: "capture_view",
    title: "Capture a view",
    summary: "Offscreen freecam screenshots (free camera, bbox framing or multi-view).",
    description:
      "Takes a screenshot through a detached freecam (the player's position and view are NOT changed, " +
      "and the free camera view is not shown on screen). The frame is rendered offscreen at width x height, " +
      "independent of the window size; maxWidth can optionally downscale the final image. Before rendering it " +
      "clears the pause screen, waits syncTicks client ticks and verifies the camera chunk is loaded; a camera " +
      "outside the render distance is rejected with an explicit error. The result reports FOV, camera safety, " +
      "clientSynced and whether all chunk sections finished compiling.\n" +
      'mode selects how the camera is set up: "camera" (default) uses the player\'s eye position and view, or an ' +
      'explicit pos/lookAt/yaw/pitch; "framing" auto-frames a build from bbox + view (south/north/east/west/top/' +
      'iso/inside; "inside" places the camera at eye height just inside a bbox corner, looking across the room — ' +
      'corner/eyeHeight/inset tune it); "multi" captures up to 6 angles in one call from bbox + views ' +
      "(rendered at 960x540 by default, maxTotalPixels budget). " +
      "Use query_blocks includeData / query_entities for authoritative decoration verification.",
    inputSchema: {
      mode: z
        .enum(["camera", "framing", "multi"])
        .optional()
        .describe(
          "camera (default): player eye or explicit pos/lookAt/yaw/pitch; framing: bbox + view auto-framing " +
            "(includes view 'inside'); multi: bbox + views for several angles in one call",
        ),
      pos: z.tuple([z.number(), z.number(), z.number()]).optional().describe('Camera position [x,y,z] (mode:"camera")'),
      lookAt: z.tuple([z.number(), z.number(), z.number()]).optional().describe('Point to look at [x,y,z] (mode:"camera")'),
      bbox: z
        .tuple([
          z.tuple([z.number().int(), z.number().int(), z.number().int()]),
          z.tuple([z.number().int(), z.number().int(), z.number().int()]),
        ])
        .optional()
        .describe('Build bounds as two opposite corners [[x,y,z],[x,y,z]] (required for framing and multi)'),
      view: z
        .enum(["south", "north", "east", "west", "top", "iso", "inside"])
        .optional()
        .describe('View direction for bbox framing (mode:"framing", default iso); "inside" is an interior eye-level view'),
      views: z
        .array(
          z.object({
            view: z.enum(["south", "north", "east", "west", "top", "iso", "inside"]),
            corner: z.enum(["auto", "nw", "ne", "sw", "se"]).optional(),
            padding: z.number().min(1).max(3).optional(),
            fov: z.number().int().min(30).max(110).optional(),
          }),
        )
        .min(1)
        .max(6)
        .optional()
        .describe('Angles to capture in one call (mode:"multi", requires bbox)'),
      corner: z
        .enum(["auto", "nw", "ne", "sw", "se"])
        .optional()
        .describe("Interior camera corner for view:'inside' (default auto = nearest to player)"),
      eyeHeight: z.number().min(0.1).max(8).optional().describe("Interior camera eye height above the floor (default 1.6)"),
      inset: z.number().min(0.25).max(8).optional().describe("Interior camera inset from the wall (default 1)"),
      padding: z.number().min(1).max(3).optional().describe("Framing distance multiplier (default 1.15)"),
      fov: z.number().int().min(30).max(110).optional().describe("Temporary vertical FOV for the capture"),
      width: z.number().int().min(64).max(8192).optional().describe("Render width in pixels (default 1280, or 960 for multi)"),
      height: z.number().int().min(64).max(8192).optional().describe("Render height in pixels (default 720, or 540 for multi)"),
      maxWidth: z.number().int().min(0).max(8192).optional().describe("Optional final downscale cap (0 or omitted = no additional downscale)"),
      maxTotalPixels: z
        .number()
        .int()
        .min(250_000)
        .max(5_000_000)
        .optional()
        .describe('Pixel budget for multi (default 2,200,000); dimensions shrink to fit'),
      settleTicks: z.number().int().min(1).max(20).optional().describe("Minimum offscreen render passes before grabbing (default 4, or 8 when paused)"),
      syncTicks: z
        .number()
        .int()
        .min(0)
        .max(100)
        .optional()
        .describe(
          "Client ticks to wait (pause screen cleared, chunk at the camera loaded) before rendering (default 3; 0 disables the pre-capture sync)",
        ),
      yaw: z.number().optional().describe('Camera yaw in degrees, 0 = +Z, 90 = -X (mode:"camera")'),
      pitch: z.number().optional().describe('Camera pitch in degrees (mode:"camera"; lookAt takes precedence when both are given)'),
    },
    async handler(args) {
      try {
        const notReady = await ensureUsable(mod);
        if (notReady) {
          return errorResult(notReady);
        }
        const player = await mod.getPlayerState();
        if (!player.inWorld) {
          return errorResult("Not in a world.");
        }
        const playerPos: [number, number, number] = [player.x ?? 0, player.y ?? 0, player.z ?? 0];
        const explicitCamera =
          args.pos !== undefined ||
          args.lookAt !== undefined ||
          args.yaw !== undefined ||
          args.pitch !== undefined;
        const mode = args.mode ?? (args.views ? "multi" : args.bbox ? "framing" : "camera");
        if (mode === "camera") {
          if (args.bbox || args.views || args.view !== undefined) {
            return errorResult('bbox/views/view are not valid with mode:"camera"; use mode:"framing" or "multi".');
          }
        } else {
          if (explicitCamera) {
            return errorResult(`pos/lookAt/yaw/pitch are not valid with mode:"${mode}"; use mode:"camera".`);
          }
          if (!args.bbox) {
            return errorResult(`mode:"${mode}" requires bbox.`);
          }
          if (mode === "framing" && args.views) {
            return errorResult('views belongs to mode:"multi".');
          }
          if (mode === "multi" && !args.views) {
            return errorResult('mode:"multi" requires views (1-6 view specs).');
          }
        }

        if (mode === "multi") {
          const viewSpecs = args.views!;
          const bounds = boundsFromCorners(args.bbox![0], args.bbox![1]);
          const requestedWidth = args.width ?? 960;
          const requestedHeight = args.height ?? 540;
          const maxTotalPixels = args.maxTotalPixels ?? 2_200_000;
          const size = fitMultiViewSize(requestedWidth, requestedHeight, viewSpecs.length, maxTotalPixels);
          const content: CallToolResult["content"] = [];
          const viewMeta: Array<Record<string, unknown>> = [];
          const hints: string[] = [];
          const maxDistance = maxCameraDistance(player);
          let anySuccess = false;

          for (const spec of viewSpecs) {
            const isInside = spec.view === "inside";
            const fov = spec.fov ?? args.fov ?? (isInside ? 75 : player.fov ?? 70);
            const aspect = size.width / size.height;
            let corner: InsideCorner = spec.corner ?? args.corner ?? "auto";
            let inset = args.inset ?? 1;
            let framing: FramingResult = isInside
              ? computeInsideFraming(bounds, {
                  corner,
                  inset,
                  eyeHeight: args.eyeHeight,
                  player: playerPos,
                })
              : computeFraming(
                  bounds,
                  spec.view as ExteriorViewDirection,
                  spec.padding ?? args.padding ?? 1.15,
                  fov,
                  aspect,
                  maxDistance,
                );
            let shot: ScreenshotResult | null = null;
            const syncState: { value: ClientSyncResult | null } = { value: null };
            let attempts = 0;
            try {
              const takeShot = async (f: FramingResult) => {
                syncState.value = await syncClient(mod, f.pos, args.syncTicks ?? 3);
                return mod.screenshot({
                  pos: f.pos,
                  yaw: f.yaw,
                  pitch: f.pitch,
                  fov,
                  width: size.width,
                  height: size.height,
                  maxWidth: args.maxWidth ?? 0,
                  settleTicks: args.settleTicks,
                });
              };
              if (isInside) {
                const retried = await captureInsideRetry(
                  bounds,
                  framing,
                  { corner, inset, eyeHeight: args.eyeHeight, player: playerPos },
                  takeShot,
                );
                shot = retried.shot;
                attempts = retried.attempts;
                framing = retried.framing;
                corner = retried.corner;
                inset = retried.inset;
              } else {
                shot = await takeShot(framing);
              }
            } catch (error) {
              viewMeta.push({ view: spec.view, corner: (spec.corner ?? args.corner) ?? null, error: (error as Error).message });
              continue;
            }
            if (!shot) {
              continue;
            }
            if (!shot.camera.chunkLoaded) {
              const where = framing.pos.map((value) => value.toFixed(1)).join(", ");
              viewMeta.push({
                view: framing.view,
                position: framing.pos,
                yaw: framing.yaw,
                pitch: framing.pitch,
                error: `camera is in an unloaded chunk at (${where}); the client cannot render it`,
                camera: shot.camera,
                clientSynced: syncState.value?.clientSynced ?? null,
              });
              hints.push(
                `${spec.view}: the camera chunk is not loaded at (${where}); move the player closer or reduce padding.`,
              );
              continue;
            }
            anySuccess = true;
            content.push({ type: "image" as const, data: shot.pngBase64, mimeType: "image/png" });
            viewMeta.push({
              view: framing.view,
              corner: framing.corner ?? null,
              framing,
              position: framing.pos,
              yaw: framing.yaw,
              pitch: framing.pitch,
              fov: shot.fov,
              width: shot.width,
              height: shot.height,
              attempts,
              camera: shot.camera,
              cameraChunkLoaded: shot.camera.chunkLoaded,
              cameraWarnings: shot.cameraWarnings,
              allSectionsRendered: shot.allSectionsRendered,
              stalePossible: shot.stalePossible,
              clientSynced: syncState.value?.clientSynced ?? null,
              warning: shot.warning ?? null,
            });
            if (framing.clamped) {
              hints.push(
                `${spec.view}: the camera was pulled inside the render distance (${maxDistance} blocks); ` +
                  "the framing may crop the build — move the player closer for a wider shot.",
              );
            }
            if (syncState.value && !syncState.value.clientSynced && syncState.value.note) {
              hints.push(`${spec.view}: ${syncState.value.note}`);
            }
            if (shot.allSectionsRendered === false) {
              hints.push(`${spec.view}: some chunk sections were still compiling; retry with a larger settleTicks.`);
            }
            if (shot.stalePossible) {
              hints.push(`${spec.view}: the view may lag behind recent block changes; verify with query_blocks.`);
            }
            if (shot.cameraWarnings.length > 0) {
              hints.push(`${spec.view}: ${shot.cameraWarnings.join(" ")}`);
            }
            if (isInside && shot.camera.inSolid) {
              hints.push(`${spec.view}: the interior camera is still inside a solid block after retries; adjust inset or corner.`);
            }
          }

          if (!anySuccess) {
            return errorResult("All capture views failed. Check the bbox and camera options.");
          }
          const meta: Record<string, unknown> = {
            mode: "multi",
            multiView: true,
            requestedWidth,
            requestedHeight,
            width: size.width,
            height: size.height,
            scale: size.scale,
            maxTotalPixels,
            views: viewMeta,
          };
          if (hints.length > 0) {
            meta.hint = [...new Set(hints)].join(" ");
          }
          content.push({ type: "text" as const, text: JSON.stringify(meta) });
          return { content };
        }

        const viewName = args.view ?? "iso";
        const isInside = viewName === "inside";
        const width = args.width ?? 1280;
        const height = args.height ?? 720;
        const fov = args.fov ?? (isInside ? 75 : player.fov ?? 70);
        const aspect = width / height;
        const maxDistance = maxCameraDistance(player);
        let bounds: Bounds | null = null;
        let framing: FramingResult | undefined;
        let eye: [number, number, number];
        let yaw: number;
        let pitch: number;

        if (mode === "framing") {
          bounds = boundsFromCorners(args.bbox![0], args.bbox![1]);
          framing = isInside
            ? computeInsideFraming(bounds, {
                corner: args.corner ?? "auto",
                inset: args.inset,
                eyeHeight: args.eyeHeight,
                player: playerPos,
              })
            : computeFraming(
                bounds,
                viewName as ExteriorViewDirection,
                args.padding ?? 1.15,
                fov,
                aspect,
                maxDistance,
              );
          eye = framing.pos;
          yaw = framing.yaw;
          pitch = framing.pitch;
        } else {
          eye = args.pos ?? [player.x ?? 0, player.eyeY ?? (player.y ?? 0) + 1.6, player.z ?? 0];
          yaw = args.yaw ?? player.yaw ?? 0;
          pitch = args.pitch ?? player.pitch ?? 0;
          if (args.lookAt) {
            const dx = args.lookAt[0] - eye[0];
            const dy = args.lookAt[1] - eye[1];
            const dz = args.lookAt[2] - eye[2];
            const horizontal = Math.sqrt(dx * dx + dz * dz);
            yaw = (Math.atan2(-dx, dz) * 180) / Math.PI;
            pitch = (-Math.atan2(dy, horizontal) * 180) / Math.PI;
          }
        }

        let shot: ScreenshotResult | null = null;
        let sync: ClientSyncResult | null = null;
        let attempts = 0;
        if (isInside && bounds && framing) {
          const takeShot = async (f: FramingResult) => {
            sync = await syncClient(mod, f.pos, args.syncTicks ?? 3);
            return mod.screenshot({
              pos: f.pos,
              yaw: f.yaw,
              pitch: f.pitch,
              fov,
              width,
              height,
              maxWidth: args.maxWidth ?? 0,
              settleTicks: args.settleTicks,
            });
          };
          const retried = await captureInsideRetry(
            bounds,
            framing,
            {
              corner: args.corner ?? "auto",
              inset: args.inset ?? 1,
              eyeHeight: args.eyeHeight,
              player: playerPos,
            },
            takeShot,
          );
          shot = retried.shot;
          attempts = retried.attempts;
          framing = retried.framing;
        } else {
          sync = await syncClient(mod, eye, args.syncTicks ?? 3);
          shot = await mod.screenshot({
            pos: eye,
            yaw,
            pitch,
            lookAt: args.lookAt,
            fov: framing ? fov : args.fov,
            width,
            height,
            maxWidth: args.maxWidth ?? 0,
            settleTicks: args.settleTicks,
          });
        }
        if (framing) {
          eye = framing.pos;
          yaw = framing.yaw;
          pitch = framing.pitch;
        }
        if (!shot) {
          return errorResult("Screenshot failed.");
        }
        if (!shot.camera.chunkLoaded) {
          const where = eye.map((value) => value.toFixed(1)).join(", ");
          return errorResult(
            `The camera is in an unloaded chunk at (${where}), so the client cannot render it. ` +
              `The render distance is ${player.renderDistance ?? "unknown"} chunk(s); ` +
              "move the player closer to the build, reduce padding, or use a preview instead.",
          );
        }
        const meta: Record<string, unknown> = {
          mode,
          width: shot.width,
          height: shot.height,
          originalWidth: shot.originalWidth,
          originalHeight: shot.originalHeight,
          scale: shot.scale,
          position: eye.map((value) => Number(value.toFixed(2))),
          yaw: Number(yaw.toFixed(2)),
          pitch: Number(pitch.toFixed(2)),
          fov: shot.fov,
          renderWidth: shot.originalWidth,
          renderHeight: shot.originalHeight,
          maxWidth: shot.maxWidth,
          wasPaused: shot.wasPaused,
          windowActive: shot.windowActive,
          serverPaused: shot.serverPaused,
          pauseSuppressed: shot.pauseSuppressed,
          settleTicks: shot.settleTicks,
          framesRendered: shot.framesRendered,
          allSectionsRendered: shot.allSectionsRendered,
          repaused: shot.repaused,
          stalePossible: shot.stalePossible,
          camera: shot.camera,
          cameraChunkLoaded: shot.camera.chunkLoaded,
          cameraWarnings: shot.cameraWarnings,
          clientSynced: sync?.clientSynced ?? null,
          lookAtApplied: Boolean(args.lookAt),
          warning: shot.warning ?? null,
          view: framing?.view ?? "camera",
          corner: framing?.corner ?? null,
          attempts,
        };
        if (framing) {
          meta.framing = framing;
        }
        const hints: string[] = [];
        if (shot.allSectionsRendered === false) {
          hints.push("Some chunk sections were still compiling; retry with a larger settleTicks if the image has gaps.");
        }
        if (shot.stalePossible) {
          hints.push(
            "The view may lag behind recent block changes. Verify with query_blocks or focus the game window and retry.",
          );
        }
        if (shot.cameraWarnings.length > 0) {
          hints.push(...shot.cameraWarnings);
        }
        if (isInside && shot.camera.inSolid) {
          hints.push("The interior camera is still inside a solid block after retries; adjust inset or corner.");
        }
        if (framing?.clamped) {
          hints.push(
            `The fitted camera was pulled inside the render distance (${maxDistance} blocks), so the framing may ` +
              "crop the build; move the player closer for a wider shot.",
          );
        } else if (framing && framing.distance > 256) {
          hints.push("The fitted camera is far from the build; chunks may not be loaded around it.");
        }
        if (sync && !sync.clientSynced && sync.note) {
          hints.push(sync.note);
        }
        if (hints.length > 0) {
          meta.hint = hints.join(" ");
        }
        return {
          content: [
            { type: "image" as const, data: shot.pngBase64, mimeType: "image/png" },
            { type: "text" as const, text: JSON.stringify(meta) },
          ],
        };
      } catch (error) {
        return errorResult((error as Error).message);
      }
    },
  }),
  ];
}
