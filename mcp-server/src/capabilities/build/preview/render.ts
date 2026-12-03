import { parseHex } from "../color.js";
import { baseBlockId, isAirBlock } from "../blockSpec.js";
import type { Bounds, Op, Palette } from "../../../core/domain.js";
import { boundsOf, previewBlockAlpha, previewBlockBoxes } from "./geometry.js";
import { encodePng } from "./png.js";

export type PreviewView = "iso" | "back" | "top";

export interface PreviewOptions {
  size?: number;
  background?: string;
  view?: PreviewView;
  focus?: Bounds;
  contextOps?: Op[];
  dimContext?: boolean;
}

export interface PreviewResult {
  png: Buffer;
  width: number;
  height: number;
  scale: number;
  visibleBlocks: number;
  totalBlocks: number;
  contextBlocks: number;
  bbox: Bounds | null;
}

type Rgb255 = [number, number, number];
type Point = [number, number];

const FALLBACK_COLORS: Record<string, string> = {
  "minecraft:water": "#3f76e4",
  "minecraft:lava": "#d45a12",
  "minecraft:fire": "#ff9a1f",
  "minecraft:soul_fire": "#3cc7d6",
  "minecraft:redstone_wire": "#a51b0b",
  "minecraft:torch": "#ffbd4a",
  "minecraft:wall_torch": "#ffbd4a",
  "minecraft:glowstone": "#ffd36b",
  "minecraft:sea_lantern": "#cfe8e2",
  "minecraft:shroomlight": "#f4a95e",
};

function toRgb255(hex: string): Rgb255 {
  const rgb = parseHex(hex);
  return [Math.round(rgb.r * 255), Math.round(rgb.g * 255), Math.round(rgb.b * 255)];
}

function shade(color: Rgb255, factor: number): Rgb255 {
  return [
    Math.min(255, Math.round(color[0] * factor)),
    Math.min(255, Math.round(color[1] * factor)),
    Math.min(255, Math.round(color[2] * factor)),
  ];
}

function fillBackground(fb: Uint8Array, width: number, height: number, color: Rgb255): void {
  for (let i = 0; i < width * height; i++) {
    const offset = i * 4;
    fb[offset] = color[0];
    fb[offset + 1] = color[1];
    fb[offset + 2] = color[2];
    fb[offset + 3] = 255;
  }
}

function fillPolygon(
  fb: Uint8Array,
  width: number,
  height: number,
  points: Point[],
  color: Rgb255,
  alpha = 1,
): void {
  if (alpha <= 0) {
    return;
  }
  let minY = Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    if (point[1] < minY) minY = point[1];
    if (point[1] > maxY) maxY = point[1];
  }
  const y0 = Math.max(0, Math.floor(minY));
  const y1 = Math.min(height - 1, Math.ceil(maxY));
  const crossings: number[] = [];
  for (let y = y0; y <= y1; y++) {
    const scan = y + 0.5;
    crossings.length = 0;
    for (let i = 0; i < points.length; i++) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      if ((a[1] <= scan && b[1] > scan) || (b[1] <= scan && a[1] > scan)) {
        crossings.push(a[0] + ((scan - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
      }
    }
    if (crossings.length < 2) {
      continue;
    }
    crossings.sort((a, b) => a - b);
    for (let i = 0; i + 1 < crossings.length; i += 2) {
      const x0 = Math.max(0, Math.ceil(crossings[i] - 0.5));
      const x1 = Math.min(width - 1, Math.floor(crossings[i + 1] - 0.5));
      for (let x = x0; x <= x1; x++) {
        const offset = (y * width + x) * 4;
        if (alpha >= 1) {
          fb[offset] = color[0];
          fb[offset + 1] = color[1];
          fb[offset + 2] = color[2];
        } else {
          fb[offset] = Math.round(color[0] * alpha + fb[offset] * (1 - alpha));
          fb[offset + 1] = Math.round(color[1] * alpha + fb[offset + 1] * (1 - alpha));
          fb[offset + 2] = Math.round(color[2] * alpha + fb[offset + 2] * (1 - alpha));
        }
        fb[offset + 3] = 255;
      }
    }
  }
}

/**
 * Renders an isometric preview of the final block volume. Fully enclosed
 * blocks are culled; sub-block geometry is painted far-to-near with simple
 * face shading, so the result is a fast, dependency-free approximation.
 */
export function renderIsometric(ops: Op[], palette: Palette, options: PreviewOptions = {}): PreviewResult {
  const width = Math.max(128, Math.min(2048, options.size ?? 768));
  const height = Math.max(128, Math.min(2048, options.size ?? 768));
  const view: PreviewView = options.view ?? "iso";
  const background = toRgb255(options.background ?? "#151a21");
  const colors = new Map<string, Rgb255>();
  for (const entry of palette.blocks) {
    try {
      colors.set(entry.id, toRgb255(entry.hex));
    } catch {
      // ignore malformed palette colours
    }
  }
  for (const [id, hex] of Object.entries(FALLBACK_COLORS)) {
    if (!colors.has(id)) {
      colors.set(id, toRgb255(hex));
    }
  }

  const focus = options.focus;
  const inFocus = (x: number, y: number, z: number): boolean =>
    !focus ||
    (x >= focus.minX && x <= focus.maxX && y >= focus.minY && y <= focus.maxY && z >= focus.minZ && z <= focus.maxZ);

  const volume = new Map<string, Op>();
  const contextVolume = new Map<string, Op>();
  const occupiedKeys = new Set<string>();
  let totalBlocks = 0;
  for (const op of ops) {
    const key = `${op.x},${op.y},${op.z}`;
    occupiedKeys.add(key);
    if (isAirBlock(op.block)) {
      continue;
    }
    totalBlocks++;
    if (inFocus(op.x, op.y, op.z)) {
      volume.set(key, op);
    }
  }
  for (const op of options.contextOps ?? []) {
    if (isAirBlock(op.block) || !inFocus(op.x, op.y, op.z)) {
      continue;
    }
    const key = `${op.x},${op.y},${op.z}`;
    if (!occupiedKeys.has(key) && !contextVolume.has(key)) {
      contextVolume.set(key, op);
    }
  }

  const fb = new Uint8Array(width * height * 4);
  fillBackground(fb, width, height, background);
  const bbox = boundsOf(ops.filter((op) => !isAirBlock(op.block)));
  if (volume.size === 0 && contextVolume.size === 0) {
    return {
      png: encodePng(width, height, fb),
      width,
      height,
      scale: 1,
      visibleBlocks: 0,
      totalBlocks,
      contextBlocks: 0,
      bbox,
    };
  }

  function chooseVisible(source: Map<string, Op>): Op[] {
    const visible: Op[] = [];
    for (const op of source.values()) {
      const { x, y, z } = op;
      const enclosed =
        source.has(`${x + 1},${y},${z}`) &&
        source.has(`${x - 1},${y},${z}`) &&
        source.has(`${x},${y + 1},${z}`) &&
        source.has(`${x},${y - 1},${z}`) &&
        source.has(`${x},${y},${z + 1}`) &&
        source.has(`${x},${y},${z - 1}`);
      if (!enclosed) {
        visible.push(op);
      }
    }
    return visible;
  }

  const visible = chooseVisible(volume);
  const visibleContext = chooseVisible(contextVolume);

  function dim(color: Rgb255): Rgb255 {
    const amount = options.dimContext === false ? 0.35 : 0.62;
    return [
      Math.round(color[0] * (1 - amount) + background[0] * amount),
      Math.round(color[1] * (1 - amount) + background[1] * amount),
      Math.round(color[2] * (1 - amount) + background[2] * amount),
    ];
  }

  interface PaintBox {
    x0: number;
    x1: number;
    y0: number;
    y1: number;
    z0: number;
    z1: number;
    color: Rgb255;
    alpha: number;
    context: boolean;
  }

  const paint: PaintBox[] = [];
  function addOps(list: Op[], isContext: boolean): void {
    for (const op of list) {
      const raw = colors.get(baseBlockId(op.block)) ?? [150, 148, 145];
      const color = isContext ? dim(raw as Rgb255) : (raw as Rgb255);
      const alpha = isContext ? 1 : previewBlockAlpha(op.block);
      for (const b of previewBlockBoxes(op.block)) {
        paint.push({
          x0: op.x + b.x0,
          x1: op.x + b.x1,
          y0: op.y + b.y0,
          y1: op.y + b.y1,
          z0: op.z + b.z0,
          z1: op.z + b.z1,
          color,
          alpha,
          context: isContext,
        });
      }
    }
  }
  addOps(visibleContext, true);
  addOps(visible, false);

  function projectPoint(x: number, y: number, z: number): { px: number; py: number } {
    if (view === "top") {
      return { px: x, py: z };
    }
    const ax = view === "back" ? -x : x;
    const az = view === "back" ? -z : z;
    return { px: ax - az, py: (ax + az) * 0.5 - y + 0.5 };
  }

  let minPx = Infinity;
  let maxPx = -Infinity;
  let minPy = Infinity;
  let maxPy = -Infinity;
  for (const b of paint) {
    for (const x of [b.x0, b.x1]) {
      for (const y of [b.y0, b.y1]) {
        for (const z of [b.z0, b.z1]) {
          const projected = projectPoint(x, y, z);
          if (projected.px < minPx) minPx = projected.px;
          if (projected.px > maxPx) maxPx = projected.px;
          if (projected.py < minPy) minPy = projected.py;
          if (projected.py > maxPy) maxPy = projected.py;
        }
      }
    }
  }
  const margin = 8;
  const spanX = Math.max(1e-6, maxPx - minPx);
  const spanY = Math.max(1e-6, maxPy - minPy);
  const scale = Math.max(
    0.35,
    Math.min(64, Math.min((width - margin * 2) / spanX, (height - margin * 2) / spanY)),
  );
  const offsetX = (width - spanX * scale) / 2 - minPx * scale;
  const offsetY = (height - spanY * scale) / 2 - minPy * scale;

  function depthOf(b: PaintBox): number {
    if (view === "top") {
      return b.y1;
    }
    const ax = view === "back" ? -(b.x0 + b.x1) / 2 : (b.x0 + b.x1) / 2;
    const az = view === "back" ? -(b.z0 + b.z1) / 2 : (b.z0 + b.z1) / 2;
    return ax + az + (b.y0 + b.y1) / 2;
  }
  paint.sort((a, b) => {
    const delta = depthOf(a) - depthOf(b);
    if (delta !== 0) {
      return delta;
    }
    if (a.context !== b.context) {
      return a.context ? -1 : 1;
    }
    return a.y1 - b.y1 || a.x0 - b.x0 || a.z0 - b.z0;
  });

  function screenPoint(x: number, y: number, z: number): Point {
    const projected = projectPoint(x, y, z);
    return [offsetX + projected.px * scale, offsetY + projected.py * scale];
  }

  for (const b of paint) {
    if (view === "top") {
      const square: Point[] = [
        screenPoint(b.x0, b.y1, b.z0),
        screenPoint(b.x1, b.y1, b.z0),
        screenPoint(b.x1, b.y1, b.z1),
        screenPoint(b.x0, b.y1, b.z1),
      ];
      fillPolygon(fb, width, height, square, shade(b.color, 1.05), b.alpha);
      continue;
    }
    const top: Point[] = [
      screenPoint(b.x0, b.y1, b.z0),
      screenPoint(b.x1, b.y1, b.z0),
      screenPoint(b.x1, b.y1, b.z1),
      screenPoint(b.x0, b.y1, b.z1),
    ];
    const nearZ = view === "back" ? b.z0 : b.z1;
    const nearX = view === "back" ? b.x0 : b.x1;
    const sideZ: Point[] = [
      screenPoint(b.x0, b.y0, nearZ),
      screenPoint(b.x1, b.y0, nearZ),
      screenPoint(b.x1, b.y1, nearZ),
      screenPoint(b.x0, b.y1, nearZ),
    ];
    const sideX: Point[] = [
      screenPoint(nearX, b.y0, b.z0),
      screenPoint(nearX, b.y1, b.z0),
      screenPoint(nearX, b.y1, b.z1),
      screenPoint(nearX, b.y0, b.z1),
    ];
    fillPolygon(fb, width, height, sideZ, shade(b.color, 0.72), b.alpha);
    fillPolygon(fb, width, height, sideX, shade(b.color, 0.9), b.alpha);
    fillPolygon(fb, width, height, top, shade(b.color, 1.14), b.alpha);
  }

  return {
    png: encodePng(width, height, fb),
    width,
    height,
    scale: Number(scale.toFixed(2)),
    visibleBlocks: visible.length,
    totalBlocks,
    contextBlocks: visibleContext.length,
    bbox,
  };
}
