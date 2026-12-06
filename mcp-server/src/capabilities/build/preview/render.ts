import { parseHex } from "../color.js";
import { baseBlockId, isAirBlock } from "../blockSpec.js";
import type { Bounds, Op, Palette } from "../../../core/domain.js";
import { boundsOf, previewBlockAlpha, previewBlockBoxes, previewBlockTint } from "./geometry.js";
import { encodePng } from "./png.js";

/**
 * Camera presets for the offline preview. `front` is a straight-on elevation of
 * the south face; `east`/`west` are the other cardinals. `yaw` (degrees, 0 =
 * front, 45 = iso, 90 = east, 180 = back, 270 = west) overrides the preset.
 */
export type PreviewView = "iso" | "front" | "back" | "east" | "west" | "top";
export type PreviewDiffMode = "none" | "highlight" | "only";

export interface PreviewClip {
  axis: "x" | "y" | "z";
  min?: number;
  max?: number;
}

export interface PreviewDiffStats {
  added: number;
  replaced: number;
  removed: number;
}

export interface PreviewOptions {
  size?: number;
  background?: string;
  view?: PreviewView;
  /** Custom azimuth in degrees; overrides `view` (except top). */
  yaw?: number;
  focus?: Bounds;
  contextOps?: Op[];
  dimContext?: boolean;
  diffMode?: PreviewDiffMode;
  beforeOps?: Op[];
  clip?: PreviewClip;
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
  view: PreviewView;
  /** Azimuth actually used, or null for the top view. */
  yawUsed: number | null;
  diff?: PreviewDiffStats;
}

const VIEW_YAW: Record<Exclude<PreviewView, "top">, number> = {
  front: 0,
  iso: 45,
  east: 90,
  back: 180,
  west: 270,
};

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

/** Applies a biome tint to a grayscale texture colour while keeping its luminance variation. */
function applyTint(color: Rgb255, tint: Rgb255): Rgb255 {
  const luminance = (0.299 * color[0] + 0.587 * color[1] + 0.114 * color[2]) / 255;
  const factor = 0.25 + luminance * 1.35;
  return [
    Math.min(255, Math.round(tint[0] * factor)),
    Math.min(255, Math.round(tint[1] * factor)),
    Math.min(255, Math.round(tint[2] * factor)),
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
  const requestedYaw = options.yaw !== undefined && Number.isFinite(options.yaw) ? options.yaw : null;
  const yawUsed =
    view === "top" ? null : (((requestedYaw ?? VIEW_YAW[view]) % 360) + 360) % 360;
  // Iso (and custom yaw) use a 45-degree downward tilt; cardinal views are
  // closer to a true elevation so the requested face is easy to inspect.
  const elevation = view === "iso" || requestedYaw !== null ? Math.SQRT1_2 : 0.35;
  const cosYaw = yawUsed === null ? 1 : Math.cos((yawUsed * Math.PI) / 180);
  const sinYaw = yawUsed === null ? 0 : Math.sin((yawUsed * Math.PI) / 180);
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
  const clip = options.clip;
  const diffMode: PreviewDiffMode = options.diffMode ?? "none";
  const inClip = (x: number, y: number, z: number): boolean => {
    if (!clip) return true;
    const v = clip.axis === "x" ? x : clip.axis === "y" ? y : z;
    if (clip.min !== undefined && v < clip.min) return false;
    if (clip.max !== undefined && v > clip.max) return false;
    return true;
  };
  const inFocus = (x: number, y: number, z: number): boolean =>
    inClip(x, y, z) &&
    (!focus ||
      (x >= focus.minX && x <= focus.maxX && y >= focus.minY && y <= focus.maxY && z >= focus.minZ && z <= focus.maxZ));

  const beforeMap = new Map<string, string>();
  if (diffMode !== "none") {
    const refOps = options.beforeOps ?? options.contextOps ?? [];
    for (const op of refOps) {
      if (!isAirBlock(op.block)) {
        beforeMap.set(`${op.x},${op.y},${op.z}`, op.block);
      }
    }
  }

  const volume = new Map<string, Op>();
  const removedVolume = new Map<string, Op>();
  const diffKindByKey = new Map<string, "added" | "replaced" | "removed">();
  const diffStats: PreviewDiffStats = { added: 0, replaced: 0, removed: 0 };
  const contextVolume = new Map<string, Op>();
  const occupiedKeys = new Set<string>();
  let totalBlocks = 0;
  for (const op of ops) {
    const key = `${op.x},${op.y},${op.z}`;
    occupiedKeys.add(key);
    const prevBlock = beforeMap.get(key);
    if (isAirBlock(op.block)) {
      if (diffMode !== "none" && prevBlock) {
        diffStats.removed++;
        diffKindByKey.set(key, "removed");
        if (inFocus(op.x, op.y, op.z)) {
          removedVolume.set(key, { x: op.x, y: op.y, z: op.z, block: prevBlock });
        }
      }
      continue;
    }
    totalBlocks++;
    if (diffMode !== "none") {
      if (!prevBlock) {
        diffStats.added++;
        diffKindByKey.set(key, "added");
      } else if (prevBlock !== op.block) {
        diffStats.replaced++;
        diffKindByKey.set(key, "replaced");
      }
    }
    if (inFocus(op.x, op.y, op.z)) {
      volume.set(key, op);
    }
  }
  if (diffMode !== "none" && options.beforeOps) {
    for (const [key, prevBlock] of beforeMap) {
      if (occupiedKeys.has(key)) {
        continue;
      }
      diffStats.removed++;
      diffKindByKey.set(key, "removed");
      const [xs, ys, zs] = key.split(",");
      const x = Number(xs);
      const y = Number(ys);
      const z = Number(zs);
      if (inFocus(x, y, z)) {
        removedVolume.set(key, { x, y, z, block: prevBlock });
      }
    }
  }
  if (diffMode !== "only") {
    for (const op of options.contextOps ?? []) {
      if (isAirBlock(op.block) || !inFocus(op.x, op.y, op.z)) {
        continue;
      }
      const key = `${op.x},${op.y},${op.z}`;
      if (!occupiedKeys.has(key) && !contextVolume.has(key)) {
        contextVolume.set(key, op);
      }
    }
  }

  const fb = new Uint8Array(width * height * 4);
  fillBackground(fb, width, height, background);
  const bbox = boundsOf(ops.filter((op) => !isAirBlock(op.block)));
  if (volume.size === 0 && contextVolume.size === 0 && removedVolume.size === 0) {
    return {
      png: encodePng(width, height, fb),
      width,
      height,
      scale: 1,
      visibleBlocks: 0,
      totalBlocks,
      contextBlocks: 0,
      bbox,
      view,
      yawUsed,
      ...(diffMode !== "none" ? { diff: diffStats } : {}),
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
  const visibleRemoved = chooseVisible(removedVolume);

  function dim(color: Rgb255): Rgb255 {
    const amount = options.dimContext === false ? 0.35 : 0.62;
    return [
      Math.round(color[0] * (1 - amount) + background[0] * amount),
      Math.round(color[1] * (1 - amount) + background[1] * amount),
      Math.round(color[2] * (1 - amount) + background[2] * amount),
    ];
  }

  function blendColor(base: Rgb255, accent: Rgb255, weight: number): Rgb255 {
    return [
      Math.round(base[0] * (1 - weight) + accent[0] * weight),
      Math.round(base[1] * (1 - weight) + accent[1] * weight),
      Math.round(base[2] * (1 - weight) + accent[2] * weight),
    ];
  }

  const DIFF_ADDED: Rgb255 = [72, 214, 118];
  const DIFF_REPLACED: Rgb255 = [245, 178, 52];
  const DIFF_REMOVED: Rgb255 = [232, 72, 72];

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
  function addOps(list: Op[], isContext: boolean, forceRemoved = false): void {
    for (const op of list) {
      const raw = colors.get(baseBlockId(op.block)) ?? [150, 148, 145];
      const tint = previewBlockTint(op.block);
      const tinted = tint ? applyTint(raw as Rgb255, toRgb255(tint)) : (raw as Rgb255);
      let color = isContext ? dim(tinted) : tinted;
      let alpha = isContext ? 1 : previewBlockAlpha(op.block);
      if (forceRemoved) {
        color = DIFF_REMOVED;
        alpha = 0.55;
      } else if (!isContext && diffMode !== "none") {
        const dk = diffKindByKey.get(`${op.x},${op.y},${op.z}`);
        if (dk === "added") color = blendColor(color, DIFF_ADDED, 0.55);
        else if (dk === "replaced") color = blendColor(color, DIFF_REPLACED, 0.55);
      }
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
  addOps(visibleRemoved, false, true);

  function projectPoint(x: number, y: number, z: number): { px: number; py: number } {
    if (view === "top") {
      return { px: x, py: z };
    }
    // Camera azimuth: 0 = south/front (camera at +Z), 45 = iso (camera at +X,+Z).
    return {
      px: x * cosYaw - z * sinYaw,
      py: elevation * (x * sinYaw + z * cosYaw) - y,
    };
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
    const cx = (b.x0 + b.x1) / 2;
    const cz = (b.z0 + b.z1) / 2;
    return cx * sinYaw + cz * cosYaw;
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
    // Back-face culling for the current azimuth: paint only the faces the
    // camera can actually see, so front/east/west views stay readable instead
    // of showing the far side through the block.
    const sides: Array<{ points: Point[]; factor: number }> = [];
    if (cosYaw > 1e-6) {
      sides.push({
        points: [
          screenPoint(b.x0, b.y0, b.z1),
          screenPoint(b.x1, b.y0, b.z1),
          screenPoint(b.x1, b.y1, b.z1),
          screenPoint(b.x0, b.y1, b.z1),
        ],
        factor: 0.72,
      });
    } else if (cosYaw < -1e-6) {
      sides.push({
        points: [
          screenPoint(b.x1, b.y0, b.z0),
          screenPoint(b.x0, b.y0, b.z0),
          screenPoint(b.x0, b.y1, b.z0),
          screenPoint(b.x1, b.y1, b.z0),
        ],
        factor: 0.72,
      });
    }
    if (sinYaw > 1e-6) {
      sides.push({
        points: [
          screenPoint(b.x1, b.y0, b.z1),
          screenPoint(b.x1, b.y0, b.z0),
          screenPoint(b.x1, b.y1, b.z0),
          screenPoint(b.x1, b.y1, b.z1),
        ],
        factor: 0.9,
      });
    } else if (sinYaw < -1e-6) {
      sides.push({
        points: [
          screenPoint(b.x0, b.y0, b.z0),
          screenPoint(b.x0, b.y0, b.z1),
          screenPoint(b.x0, b.y1, b.z1),
          screenPoint(b.x0, b.y1, b.z0),
        ],
        factor: 0.9,
      });
    }
    for (const side of sides) {
      fillPolygon(fb, width, height, side.points, shade(b.color, side.factor), b.alpha);
    }
    const top: Point[] = [
      screenPoint(b.x0, b.y1, b.z0),
      screenPoint(b.x1, b.y1, b.z0),
      screenPoint(b.x1, b.y1, b.z1),
      screenPoint(b.x0, b.y1, b.z1),
    ];
    fillPolygon(fb, width, height, top, shade(b.color, 1.14), b.alpha);
  }

  return {
    png: encodePng(width, height, fb),
    width,
    height,
    scale: Number(scale.toFixed(2)),
    visibleBlocks: visible.length + visibleRemoved.length,
    totalBlocks,
    contextBlocks: visibleContext.length,
    bbox,
    view,
    yawUsed,
    ...(diffMode !== "none" ? { diff: diffStats } : {}),
  };
}
