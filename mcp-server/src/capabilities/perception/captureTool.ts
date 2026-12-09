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
import type { PlayerState, ScreenshotResult } from "../../core/protocol.js";
import { boundsFromCorners, fitMultiViewSize } from "../build/helpers.js";

/** Camera distance that stays comfortably inside the client's loaded chunk radius. */
function maxCameraDistance(player: PlayerState): number {
  const renderDistance = player.renderDistance ?? 12;
  return Math.max(24, (renderDistance - 1) * 16);
}

interface InsideRetryOptions {
  corner: InsideCorner;
  inset: number;
  eyeHeight?: number;
  player?: [number, number, number];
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
    summary: "Capture a screenshot (offscreen freecam in creative/spectator; player viewport in survival/adventure).",
    description:
      'In creative/spectator mode, captures an offscreen freecam screenshot without moving the player (modes: "camera", "framing", "multi"). ' +
      "In survival/adventure mode, captures the current player viewport directly (only maxWidth applies).",
    inputSchema: {
      mode: z
        .enum(["camera", "framing", "multi"])
        .optional()
        .describe("Capture mode (inferred from views/bbox if omitted)"),
      pos: z.tuple([z.number(), z.number(), z.number()]).optional().describe('Camera [x,y,z] (mode:"camera")'),
      lookAt: z.tuple([z.number(), z.number(), z.number()]).optional().describe('Target [x,y,z] (mode:"camera")'),
      bbox: z
        .tuple([
          z.tuple([z.number().int(), z.number().int(), z.number().int()]),
          z.tuple([z.number().int(), z.number().int(), z.number().int()]),
        ])
        .optional()
        .describe("Build bounds [[x1,y1,z1],[x2,y2,z2]] (framing/multi)"),
      view: z
        .enum(["south", "north", "east", "west", "top", "iso", "inside"])
        .optional()
        .describe('Framing direction (default iso; "inside" = interior view)'),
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
        .describe('View list for mode:"multi"'),
      corner: z
        .enum(["auto", "nw", "ne", "sw", "se"])
        .optional()
        .describe('Interior corner for view:"inside" (default auto)'),
      eyeHeight: z.number().min(0.1).max(8).optional().describe("Interior eye height (default 1.6)"),
      inset: z.number().min(0.25).max(8).optional().describe("Interior wall inset (default 1)"),
      padding: z.number().min(1).max(3).optional().describe("Framing distance multiplier (default 1.15)"),
      fov: z.number().int().min(30).max(110).optional().describe("Vertical FOV"),
      width: z.number().int().min(64).max(8192).optional().describe("Width in px (default 1280; 960 for multi)"),
      height: z.number().int().min(64).max(8192).optional().describe("Height in px (default 720; 540 for multi)"),
      maxWidth: z.number().int().min(0).max(8192).optional().describe("Optional downscale width cap"),
      maxTotalPixels: z
        .number()
        .int()
        .min(250_000)
        .max(5_000_000)
        .optional()
        .describe('Total pixel budget for mode:"multi" (default 2,200,000)'),
      settleTicks: z.number().int().min(1).max(20).optional().describe("Render settle passes (default 4)"),
      yaw: z.number().optional().describe('Yaw in degrees, 0=+Z, 90=-X (mode:"camera")'),
      pitch: z.number().optional().describe('Pitch in degrees (mode:"camera"; overridden by lookAt)'),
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
        const isCreativeOrSpectator = Boolean(
          player.creative ||
          player.spectator ||
          player.gameMode === "creative" ||
          player.gameMode === "spectator",
        );
        if (!isCreativeOrSpectator) {
          const hasOffscreenOnlyArgs =
            (args.mode !== undefined && args.mode !== "camera") ||
            args.pos !== undefined ||
            args.lookAt !== undefined ||
            args.yaw !== undefined ||
            args.pitch !== undefined ||
            args.bbox !== undefined ||
            args.views !== undefined ||
            args.view !== undefined ||
            args.corner !== undefined ||
            args.eyeHeight !== undefined ||
            args.inset !== undefined ||
            args.padding !== undefined ||
            args.fov !== undefined ||
            args.width !== undefined ||
            args.height !== undefined ||
            args.settleTicks !== undefined ||
            args.maxTotalPixels !== undefined;
          if (hasOffscreenOnlyArgs) {
            return errorResult(
              "In survival/adventure mode, capture_view captures the current player viewport only " +
                "(offscreen freecam, framing, multi-view, and custom camera pose/size/fov require creative or spectator mode). " +
                'Only maxWidth is supported; use move(action:"look") to aim the player before capturing.',
            );
          }
          const shot = await mod.screenshot({
            source: "player",
            maxWidth: args.maxWidth ?? 0,
          });
          if (!shot) {
            return errorResult("Screenshot failed.");
          }
          const eye: [number, number, number] = [
            player.x ?? 0,
            player.eyeY ?? (player.y ?? 0) + 1.62,
            player.z ?? 0,
          ];
          const yaw = player.yaw ?? 0;
          const pitch = player.pitch ?? 0;
          const meta: Record<string, unknown> = {
            source: shot.source ?? "player",
            mode: "player",
            view: "player",
            width: shot.width,
            height: shot.height,
            originalWidth: shot.originalWidth,
            originalHeight: shot.originalHeight,
            scale: shot.scale,
            position: eye.map((value) => Number(value.toFixed(2))),
            yaw: Number(yaw.toFixed(2)),
            pitch: Number(pitch.toFixed(2)),
            fov: shot.fov,
            maxWidth: shot.maxWidth,
            allSectionsRendered: shot.allSectionsRendered,
            camera: shot.camera,
            cameraChunkLoaded: shot.camera.chunkLoaded,
            cameraWarnings: shot.cameraWarnings,
            warning: shot.warning ?? null,
          };
          const hints: string[] = [];
          if (shot.allSectionsRendered === false) {
            hints.push("Some chunk sections were still compiling when the player viewport was grabbed.");
          }
          if (shot.cameraWarnings.length > 0) {
            hints.push(...shot.cameraWarnings);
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
        }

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
            let attempts = 0;
            try {
              const takeShot = async (f: FramingResult) =>
                mod.screenshot({
                  source: "offscreen",
                  pos: f.pos,
                  yaw: f.yaw,
                  pitch: f.pitch,
                  fov,
                  width: size.width,
                  height: size.height,
                  maxWidth: args.maxWidth ?? 0,
                  settleTicks: args.settleTicks,
                });
              if (isInside) {
                const retried = await captureInsideRetry(
                  bounds,
                  framing,
                  { corner, inset, eyeHeight: args.eyeHeight },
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
              });
              hints.push(
                `${spec.view}: the camera chunk is not loaded at (${where}); reduce padding, use run_build_script(mode:"preview"), ` +
                  "or remind the player to stay near the build area so chunks stay loaded (do not teleport the player).",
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
              warning: shot.warning ?? null,
            });
            if (framing.clamped) {
              hints.push(
                `${spec.view}: the camera was pulled inside the render distance (${maxDistance} blocks); ` +
                  'the framing may crop the build — try a wider fov or run_build_script(mode:"preview") instead of moving the player.',
              );
            }
            if (shot.allSectionsRendered === false) {
              hints.push(`${spec.view}: some chunk sections were still compiling; retry with a larger settleTicks.`);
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
            source: "offscreen",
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
        let attempts = 0;
        if (isInside && bounds && framing) {
          const takeShot = async (f: FramingResult) =>
            mod.screenshot({
              source: "offscreen",
              pos: f.pos,
              yaw: f.yaw,
              pitch: f.pitch,
              fov,
              width,
              height,
              maxWidth: args.maxWidth ?? 0,
              settleTicks: args.settleTicks,
            });
          const retried = await captureInsideRetry(
            bounds,
            framing,
            {
              corner: args.corner ?? "auto",
              inset: args.inset ?? 1,
              eyeHeight: args.eyeHeight,
            },
            takeShot,
          );
          shot = retried.shot;
          attempts = retried.attempts;
          framing = retried.framing;
        } else {
          shot = await mod.screenshot({
            source: "offscreen",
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
              'reduce padding, use run_build_script(mode:"preview"), or ask the player to stay near the build area so chunks stay loaded (do not teleport the player).',
          );
        }
        const meta: Record<string, unknown> = {
          source: shot.source ?? "offscreen",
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
          settleTicks: shot.settleTicks,
          framesRendered: shot.framesRendered,
          allSectionsRendered: shot.allSectionsRendered,
          camera: shot.camera,
          cameraChunkLoaded: shot.camera.chunkLoaded,
          cameraWarnings: shot.cameraWarnings,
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
        if (shot.cameraWarnings.length > 0) {
          hints.push(...shot.cameraWarnings);
        }
        if (isInside && shot.camera.inSolid) {
          hints.push("The interior camera is still inside a solid block after retries; adjust inset or corner.");
        }
        if (framing?.clamped) {
          hints.push(
            `The fitted camera was pulled inside the render distance (${maxDistance} blocks), so the framing may ` +
              'crop the build; try a wider fov or run_build_script(mode:"preview") instead of moving the player.',
          );
        } else if (framing && framing.distance > 256) {
          hints.push("The fitted camera is far from the build; chunks may not be loaded around it.");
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
