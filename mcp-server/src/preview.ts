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

function fillPolygon(fb: Uint8Array, width: number, height: number, points: Point[], color: Rgb255): void {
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
        fb[offset] = color[0];
        fb[offset + 1] = color[1];
        fb[offset + 2] = color[2];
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

/**
 * Renders an isometric preview of the final block volume. Fully enclosed
 * blocks are culled; the rest are painted far-to-near with simple face
 * shading, so the result is a fast, dependency-free approximation.
 */
export function renderIsometric(ops: Op[], palette: Palette, options: PreviewOptions = {}): PreviewResult {
  const width = Math.max(128, Math.min(2048, options.size ?? 768));
  const height = width;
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

  function project(op: Op): { px: number; py: number } {
    const x = view === "back" ? -op.x : op.x;
    const z = view === "back" ? -op.z : op.z;
    if (view === "top") {
      return { px: x, py: z };
    }
    return { px: x - z, py: (x + z) * 0.5 - op.y };
  }

  let minPx = Infinity;
  let maxPx = -Infinity;
  let minPy = Infinity;
  let maxPy = -Infinity;
  for (const op of visible) {
    const projected = project(op);
    const extent = view === "top" ? 0.5 : 1;
    if (projected.px - extent < minPx) minPx = projected.px - extent;
    if (projected.px + extent > maxPx) maxPx = projected.px + extent;
    if (view === "top") {
      if (projected.py - extent < minPy) minPy = projected.py - extent;
      if (projected.py + extent > maxPy) maxPy = projected.py + extent;
    } else {
      if (projected.py - 0.5 < minPy) minPy = projected.py - 0.5;
      if (projected.py + 1.5 > maxPy) maxPy = projected.py + 1.5;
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

  for (const op of visible) {
    const color = colors.get(baseBlockId(op.block)) ?? [150, 148, 145];
    const projected = project(op);
    const cx = offsetX + projected.px * scale;
    const cy = offsetY + projected.py * scale;
    if (view === "top") {
      const square: Point[] = [
        [cx - scale * 0.5, cy - scale * 0.5],
        [cx + scale * 0.5, cy - scale * 0.5],
        [cx + scale * 0.5, cy + scale * 0.5],
        [cx - scale * 0.5, cy + scale * 0.5],
      ];
      fillPolygon(fb, width, height, square, shade(color, 1.05));
      continue;
    }
    const top: Point[] = [
      [cx, cy - scale * 0.5],
      [cx + scale, cy],
      [cx, cy + scale * 0.5],
      [cx - scale, cy],
    ];
    const left: Point[] = [
      [cx - scale, cy],
      [cx, cy + scale * 0.5],
      [cx, cy + scale * 1.5],
      [cx - scale, cy + scale],
    ];
    const right: Point[] = [
      [cx, cy + scale * 0.5],
      [cx + scale, cy],
      [cx + scale, cy + scale],
      [cx, cy + scale * 1.5],
    ];
    fillPolygon(fb, width, height, top, shade(color, 1.14));
    fillPolygon(fb, width, height, left, shade(color, 0.72));
    fillPolygon(fb, width, height, right, shade(color, 0.9));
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
