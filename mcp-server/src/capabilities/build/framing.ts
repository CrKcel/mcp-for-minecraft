import type { Bounds } from "../../core/domain.js";

export type ExteriorViewDirection = "south" | "north" | "east" | "west" | "top" | "iso";
export type ViewDirection = ExteriorViewDirection | "inside";
export type InsideCorner = "auto" | "nw" | "ne" | "sw" | "se";

export interface FramingResult {
  pos: [number, number, number];
  yaw: number;
  pitch: number;
  distance: number;
  radius: number;
  center: [number, number, number];
  view: ViewDirection;
  corner?: Exclude<InsideCorner, "auto">;
  /** True when maxDistance pulled the camera closer than the fitted distance. */
  clamped?: boolean;
}

export interface InsideOptions {
  corner?: InsideCorner;
  inset?: number;
  eyeHeight?: number;
  lookHeight?: number;
  player?: [number, number, number] | null;
}

const DIRECTIONS: Record<ExteriorViewDirection, [number, number, number]> = {
  south: [0, 0, 1],
  north: [0, 0, -1],
  east: [1, 0, 0],
  west: [-1, 0, 0],
  top: [0, 1, 0],
  iso: [1 / Math.sqrt(3), 1 / Math.sqrt(3), 1 / Math.sqrt(3)],
};

export function computeFraming(
  bounds: Bounds,
  view: ExteriorViewDirection,
  padding: number,
  fovDeg: number,
  aspect: number,
  maxDistance?: number,
): FramingResult {
  if (!Number.isFinite(padding) || padding < 1) {
    throw new Error(`padding must be a finite number >= 1, got ${padding}`);
  }
  if (!Number.isFinite(fovDeg) || fovDeg <= 0 || fovDeg >= 180) {
    throw new Error(`fovDeg must be a finite number in (0, 180), got ${fovDeg}`);
  }
  if (!Number.isFinite(aspect) || aspect <= 0) {
    throw new Error(`aspect must be a finite positive number, got ${aspect}`);
  }
  const width = bounds.maxX - bounds.minX + 1;
  const height = bounds.maxY - bounds.minY + 1;
  const depth = bounds.maxZ - bounds.minZ + 1;
  const center: [number, number, number] = [
    (bounds.minX + bounds.maxX + 1) / 2,
    (bounds.minY + bounds.maxY + 1) / 2,
    (bounds.minZ + bounds.maxZ + 1) / 2,
  ];
  const radius = 0.5 * Math.sqrt(width * width + height * height + depth * depth);

  const vFov = (fovDeg * Math.PI) / 180;
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * Math.max(0.1, aspect));
  const minFov = Math.min(vFov, hFov);
  const fittedDistance = Math.max(1.5, (padding * radius) / Math.max(0.01, Math.sin(minFov / 2)));
  // Never place the camera outside the client's loaded/render distance: an
  // unloaded chunk renders as plain terrain and the capture is useless.
  const distance =
    maxDistance !== undefined && Number.isFinite(maxDistance) && maxDistance > 0
      ? Math.min(fittedDistance, Math.max(1.5, maxDistance))
      : fittedDistance;
  const clamped = distance < fittedDistance - 1e-6;

  const direction = DIRECTIONS[view];
  const pos: [number, number, number] = [
    center[0] + direction[0] * distance,
    center[1] + direction[1] * distance,
    center[2] + direction[2] * distance,
  ];
  const dx = center[0] - pos[0];
  const dy = center[1] - pos[1];
  const dz = center[2] - pos[2];
  const horizontal = Math.sqrt(dx * dx + dz * dz);
  const yaw = (Math.atan2(-dx, dz) * 180) / Math.PI;
  const pitch = (-Math.atan2(dy, horizontal) * 180) / Math.PI;

  return {
    pos: pos.map((value) => Number(value.toFixed(3))) as [number, number, number],
    yaw: Number(yaw.toFixed(3)),
    pitch: Number(pitch.toFixed(3)),
    distance: Number(distance.toFixed(3)),
    radius: Number(radius.toFixed(3)),
    center: center.map((value) => Number(value.toFixed(3))) as [number, number, number],
    view,
    clamped,
  };
}

/** Places the camera just inside a room corner, at eye height, looking across the space. */
export function computeInsideFraming(bounds: Bounds, options: InsideOptions = {}): FramingResult {
  const width = bounds.maxX - bounds.minX + 1;
  const height = bounds.maxY - bounds.minY + 1;
  const depth = bounds.maxZ - bounds.minZ + 1;
  const center: [number, number, number] = [
    (bounds.minX + bounds.maxX + 1) / 2,
    (bounds.minY + bounds.maxY + 1) / 2,
    (bounds.minZ + bounds.maxZ + 1) / 2,
  ];
  const radius = 0.5 * Math.sqrt(width * width + height * height + depth * depth);
  const requestedInset = options.inset ?? 1;
  const maxInset = Math.max(0.25, Math.min(width, depth) / 2 - 1.01);
  const inset = Math.max(0.25, Math.min(requestedInset, maxInset));
  const corner = resolveInsideCorner(bounds, options.corner ?? "auto", options.player ?? null);
  // The bbox usually includes the enclosing walls; inset from their inner faces.
  const nearX = bounds.minX + 1 + inset;
  const farX = bounds.maxX - inset;
  const nearZ = bounds.minZ + 1 + inset;
  const farZ = bounds.maxZ - inset;
  const x = clamp(corner.includes("w") ? nearX : farX, bounds.minX + 0.5, bounds.maxX + 0.5);
  const z = clamp(corner.includes("n") ? nearZ : farZ, bounds.minZ + 0.5, bounds.maxZ + 0.5);
  const eyeHeight = Math.max(0.1, options.eyeHeight ?? 1.6);
  const lookHeight = Math.max(0.1, options.lookHeight ?? 1.2);
  const maxEyeY = Math.max(bounds.minY + 1.1, bounds.maxY - 0.3);
  const y = clamp(bounds.minY + 1 + eyeHeight, bounds.minY + 1.1, maxEyeY);
  const target: [number, number, number] = [
    clamp(center[0], bounds.minX + 0.5, bounds.maxX + 0.5),
    clamp(bounds.minY + 1 + lookHeight, bounds.minY + 1, Math.max(bounds.minY + 1, bounds.maxY - 0.1)),
    clamp(center[2], bounds.minZ + 0.5, bounds.maxZ + 0.5),
  ];
  const dx = target[0] - x;
  const dy = target[1] - y;
  const dz = target[2] - z;
  const horizontal = Math.sqrt(dx * dx + dz * dz);
  const yaw = (Math.atan2(-dx, dz) * 180) / Math.PI;
  const pitch = (-Math.atan2(dy, Math.max(0.001, horizontal)) * 180) / Math.PI;
  return {
    pos: [x, y, z].map((value) => Number(value.toFixed(3))) as [number, number, number],
    yaw: Number(yaw.toFixed(3)),
    pitch: Number(pitch.toFixed(3)),
    distance: Number(horizontal.toFixed(3)),
    radius: Number(radius.toFixed(3)),
    center: center.map((value) => Number(value.toFixed(3))) as [number, number, number],
    view: "inside",
    corner,
  };
}

export function nextInsideCorner(corner: InsideCorner): InsideCorner {
  const order: InsideCorner[] = ["nw", "ne", "se", "sw"];
  const index = order.indexOf(corner);
  return order[(index + 1) % order.length];
}

function resolveInsideCorner(
  bounds: Bounds,
  corner: InsideCorner,
  player: [number, number, number] | null,
): Exclude<InsideCorner, "auto"> {
  if (corner !== "auto") {
    return corner;
  }
  if (!player) {
    return "nw";
  }
  const nearWest = player[0] <= (bounds.minX + bounds.maxX + 1) / 2;
  const nearNorth = player[2] <= (bounds.minZ + bounds.maxZ + 1) / 2;
  return `${nearNorth ? "n" : "s"}${nearWest ? "w" : "e"}` as "nw" | "ne" | "sw" | "se";
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
