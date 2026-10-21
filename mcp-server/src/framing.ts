import type { Bounds } from "./types.js";

export type ViewDirection = "south" | "north" | "east" | "west" | "top" | "iso";

export interface FramingResult {
  pos: [number, number, number];
  yaw: number;
  pitch: number;
  distance: number;
  radius: number;
  center: [number, number, number];
  view: ViewDirection;
}

const DIRECTIONS: Record<ViewDirection, [number, number, number]> = {
  south: [0, 0, 1],
  north: [0, 0, -1],
  east: [1, 0, 0],
  west: [-1, 0, 0],
  top: [0, 1, 0],
  iso: [1 / Math.sqrt(3), 1 / Math.sqrt(3), 1 / Math.sqrt(3)],
};

export function computeFraming(
  bounds: Bounds,
  view: ViewDirection,
  padding: number,
  fovDeg: number,
  aspect: number,
): FramingResult {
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
  const distance = Math.max(1.5, (padding * radius) / Math.max(0.01, Math.sin(minFov / 2)));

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
  };
}
