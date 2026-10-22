import { deflateSync } from "node:zlib";
import { parseHex } from "./color.js";
import { baseBlockId, isAirBlock } from "./diagnostics.js";
import type { Bounds, Op, Palette } from "./types.js";

export type PreviewView = "iso" | "back" | "top";

export interface PreviewOptions {
  size?: number;
  background?: string;
  view?: PreviewView;
}

export interface PreviewResult {
  png: Buffer;
  width: number;
  height: number;
  scale: number;
  visibleBlocks: number;
  totalBlocks: number;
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

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuffer = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw, { level: 6 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function boundsOf(ops: Op[]): Bounds | null {
  if (ops.length === 0) {
    return null;
  }
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const op of ops) {
    if (op.x < minX) minX = op.x;
    if (op.y < minY) minY = op.y;
    if (op.z < minZ) minZ = op.z;
    if (op.x > maxX) maxX = op.x;
    if (op.y > maxY) maxY = op.y;
    if (op.z > maxZ) maxZ = op.z;
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

export interface PreviewBlockBox {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  z0: number;
  z1: number;
}

function propertyMap(spec: string): Record<string, string> {
  const bracket = spec.indexOf("[");
  if (bracket < 0) {
    return {};
  }
  const body = spec.slice(bracket + 1, spec.endsWith("]") ? -1 : undefined);
  const props: Record<string, string> = {};
  for (const pair of body.split(",")) {
    const eq = pair.indexOf("=");
    if (eq > 0) {
      props[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
    }
  }
  return props;
}

function connected(props: Record<string, string>, name: string): boolean {
  const value = props[name];
  return value !== undefined && value !== "false" && value !== "none";
}

function fullBox(): PreviewBlockBox {
  return { x0: 0, x1: 1, y0: 0, y1: 1, z0: 0, z1: 1 };
}

/** Approximate block geometry used by the preview; coordinates are cell-local. */
export function previewBlockBoxes(spec: string): PreviewBlockBox[] {
  const base = baseBlockId(spec);
  const props = propertyMap(spec);
  if (/_slab$/.test(base)) {
    const half = props.type ?? props.half;
    if (half === "double") {
      return [fullBox()];
    }
    if (half === "top") {
      return [{ x0: 0, x1: 1, y0: 0.5, y1: 1, z0: 0, z1: 1 }];
    }
    return [{ x0: 0, x1: 1, y0: 0, y1: 0.5, z0: 0, z1: 1 }];
  }
  if (/_carpet$/.test(base)) {
    return [{ x0: 0, x1: 1, y0: 0, y1: 0.0625, z0: 0, z1: 1 }];
  }
  if (/_stairs$/.test(base)) {
    const facing = props.facing ?? "north";
    const top = props.half === "top";
    const upper =
      facing === "north"
        ? { x0: 0, x1: 1, z0: 0.5, z1: 1 }
        : facing === "south"
          ? { x0: 0, x1: 1, z0: 0, z1: 0.5 }
          : facing === "east"
            ? { x0: 0, x1: 0.5, z0: 0, z1: 1 }
            : { x0: 0.5, x1: 1, z0: 0, z1: 1 };
    const lower = { x0: 0, x1: 1, z0: 0, z1: 1 };
    if (top) {
      return [
        { ...lower, y0: 0.5, y1: 1 },
        { ...upper, y0: 0, y1: 0.5 },
      ];
    }
    return [
      { ...lower, y0: 0, y1: 0.5 },
      { ...upper, y0: 0.5, y1: 1 },
    ];
  }
  if (/_fence_gate$/.test(base)) {
    return [{ x0: 0.375, x1: 0.625, y0: 0, y1: 1, z0: 0.375, z1: 0.625 }];
  }
  if (/_fence$/.test(base)) {
    const boxes: PreviewBlockBox[] = [
      { x0: 0.375, x1: 0.625, y0: 0, y1: 1, z0: 0.375, z1: 0.625 },
    ];
    const rail = { y0: 0.375, y1: 0.75 };
    if (connected(props, "east")) boxes.push({ x0: 0.625, x1: 1, z0: 0.4375, z1: 0.5625, ...rail });
    if (connected(props, "west")) boxes.push({ x0: 0, x1: 0.375, z0: 0.4375, z1: 0.5625, ...rail });
    if (connected(props, "south")) boxes.push({ x0: 0.4375, x1: 0.5625, z0: 0.625, z1: 1, ...rail });
    if (connected(props, "north")) boxes.push({ x0: 0.4375, x1: 0.5625, z0: 0, z1: 0.375, ...rail });
    return boxes;
  }
  if (/_wall$/.test(base)) {
    const boxes: PreviewBlockBox[] = [
      { x0: 0.25, x1: 0.75, y0: 0, y1: 1, z0: 0.25, z1: 0.75 },
    ];
    const rail = { y0: 0.5, y1: 1 };
    if (connected(props, "east")) boxes.push({ x0: 0.75, x1: 1, z0: 0.375, z1: 0.625, ...rail });
    if (connected(props, "west")) boxes.push({ x0: 0, x1: 0.25, z0: 0.375, z1: 0.625, ...rail });
    if (connected(props, "south")) boxes.push({ x0: 0.375, x1: 0.625, z0: 0.75, z1: 1, ...rail });
    if (connected(props, "north")) boxes.push({ x0: 0.375, x1: 0.625, z0: 0, z1: 0.25, ...rail });
    return boxes;
  }
  if (/_pane$/.test(base) || /_bars$/.test(base)) {
    const boxes: PreviewBlockBox[] = [];
    const xConnected = connected(props, "east") || connected(props, "west");
    const zConnected = connected(props, "north") || connected(props, "south");
    const thickness = /_bars$/.test(base) ? 0.0625 : 0.03125;
    const center0 = 0.5 - thickness;
    const center1 = 0.5 + thickness;
    if (xConnected) {
      const x0 = connected(props, "west") ? 0 : 0.5;
      const x1 = connected(props, "east") ? 1 : 0.5;
      boxes.push({ x0, x1, y0: 0, y1: 1, z0: center0, z1: center1 });
    }
    if (zConnected) {
      const z0 = connected(props, "north") ? 0 : 0.5;
      const z1 = connected(props, "south") ? 1 : 0.5;
      boxes.push({ x0: center0, x1: center1, y0: 0, y1: 1, z0, z1 });
    }
    if (boxes.length === 0) {
      boxes.push({ x0: center0, x1: center1, y0: 0, y1: 1, z0: center0, z1: center1 });
    }
    return boxes;
  }
  return [fullBox()];
}

/** Approximate transparency used by the preview. */
export function previewBlockAlpha(spec: string): number {
  const base = baseBlockId(spec);
  if (base === "minecraft:water") {
    return 0.55;
  }
  if (base === "minecraft:ice" || base.endsWith("_ice") || base === "minecraft:blue_ice") {
    return 0.6;
  }
  if (base.includes("glass")) {
    return 0.4;
  }
  if (base === "minecraft:slime_block" || base === "minecraft:honey_block") {
    return 0.7;
  }
  return 1;
}

/**
 * Renders an isometric preview of the final block volume. Fully enclosed
 * blocks are culled; the rest are painted far-to-near with simple face
 * shading, so the result is a fast, dependency-free approximation.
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

  const volume = new Map<string, Op>();
  let totalBlocks = 0;
  for (const op of ops) {
    if (isAirBlock(op.block)) {
      continue;
    }
    totalBlocks++;
    volume.set(`${op.x},${op.y},${op.z}`, op);
  }

  const fb = new Uint8Array(width * height * 4);
  fillBackground(fb, width, height, background);
  const bbox = boundsOf(ops.filter((op) => !isAirBlock(op.block)));
  if (totalBlocks === 0) {
    return {
      png: encodePng(width, height, fb),
      width,
      height,
      scale: 1,
      visibleBlocks: 0,
      totalBlocks: 0,
      bbox,
    };
  }

  const visible: Op[] = [];
  for (const op of volume.values()) {
    const { x, y, z } = op;
    const enclosed =
      volume.has(`${x + 1},${y},${z}`) &&
      volume.has(`${x - 1},${y},${z}`) &&
      volume.has(`${x},${y + 1},${z}`) &&
      volume.has(`${x},${y - 1},${z}`) &&
      volume.has(`${x},${y},${z + 1}`) &&
      volume.has(`${x},${y},${z - 1}`);
    if (!enclosed) {
      visible.push(op);
    }
  }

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
  for (const op of visible) {
    for (const dx of [0, 1]) {
      for (const dy of [0, 1]) {
        for (const dz of [0, 1]) {
          const projected = projectPoint(op.x + dx, op.y + dy, op.z + dz);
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

  if (view === "top") {
    visible.sort((a, b) => a.y - b.y || a.x - b.x || a.z - b.z);
  } else {
    visible.sort((a, b) => {
      const ax = view === "back" ? -a.x : a.x;
      const az = view === "back" ? -a.z : a.z;
      const bx = view === "back" ? -b.x : b.x;
      const bz = view === "back" ? -b.z : b.z;
      return ax + a.y + az - (bx + b.y + bz) || a.y - b.y || ax - bx || az - bz;
    });
  }

  function screenPoint(x: number, y: number, z: number): Point {
    const projected = projectPoint(x, y, z);
    return [offsetX + projected.px * scale, offsetY + projected.py * scale];
  }

  for (const op of visible) {
    const color = colors.get(baseBlockId(op.block)) ?? [150, 148, 145];
    const alpha = previewBlockAlpha(op.block);
    const boxes = previewBlockBoxes(op.block);
    if (view === "top") {
      for (const box of boxes) {
        const square: Point[] = [
          screenPoint(op.x + box.x0, 0, op.z + box.z0),
          screenPoint(op.x + box.x1, 0, op.z + box.z0),
          screenPoint(op.x + box.x1, 0, op.z + box.z1),
          screenPoint(op.x + box.x0, 0, op.z + box.z1),
        ];
        fillPolygon(fb, width, height, square, shade(color, 1.05), alpha);
      }
      continue;
    }
    for (const box of boxes) {
      const x0 = op.x + box.x0;
      const x1 = op.x + box.x1;
      const y0 = op.y + box.y0;
      const y1 = op.y + box.y1;
      const z0 = op.z + box.z0;
      const z1 = op.z + box.z1;
      const top: Point[] = [
        screenPoint(x0, y1, z0),
        screenPoint(x1, y1, z0),
        screenPoint(x1, y1, z1),
        screenPoint(x0, y1, z1),
      ];
      const left: Point[] = [
        screenPoint(x0, y0, z1),
        screenPoint(x1, y0, z1),
        screenPoint(x1, y1, z1),
        screenPoint(x0, y1, z1),
      ];
      const right: Point[] = [
        screenPoint(x1, y0, z0),
        screenPoint(x1, y1, z0),
        screenPoint(x1, y1, z1),
        screenPoint(x1, y0, z1),
      ];
      fillPolygon(fb, width, height, left, shade(color, 0.72), alpha);
      fillPolygon(fb, width, height, right, shade(color, 0.9), alpha);
      fillPolygon(fb, width, height, top, shade(color, 1.14), alpha);
    }
  }

  return {
    png: encodePng(width, height, fb),
    width,
    height,
    scale: Number(scale.toFixed(2)),
    visibleBlocks: visible.length,
    totalBlocks,
    bbox,
  };
}
