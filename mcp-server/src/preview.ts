import { deflateSync } from "node:zlib";
import { parseHex } from "./color.js";
import { baseBlockId, isAirBlock } from "./diagnostics.js";
import type { Bounds, Op, Palette } from "./types.js";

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

function wallSide(props: Record<string, string>, name: string): "none" | "low" | "tall" {
  const value = props[name];
  if (value === undefined || value === "false" || value === "none") {
    return "none";
  }
  return value === "tall" ? "tall" : "low";
}

function fullBox(): PreviewBlockBox {
  return { x0: 0, x1: 1, y0: 0, y1: 1, z0: 0, z1: 1 };
}

function box(
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z0: number,
  z1: number,
): PreviewBlockBox {
  return { x0, x1, y0, y1, z0, z1 };
}

const FACING_BACK: Record<string, "north" | "south" | "east" | "west"> = {
  north: "south",
  south: "north",
  east: "west",
  west: "east",
};

const FACING_LEFT: Record<string, "north" | "south" | "east" | "west"> = {
  north: "west",
  south: "east",
  east: "north",
  west: "south",
};

const FACING_RIGHT: Record<string, "north" | "south" | "east" | "west"> = {
  north: "east",
  south: "west",
  east: "south",
  west: "north",
};

function halfRect(dir: string): PreviewBlockBox {
  if (dir === "north") {
    return box(0, 1, 0, 1, 0, 0.5);
  }
  if (dir === "south") {
    return box(0, 1, 0, 1, 0.5, 1);
  }
  if (dir === "east") {
    return box(0.5, 1, 0, 1, 0, 1);
  }
  return box(0, 0.5, 0, 1, 0, 1);
}

function edgePanel(dir: string): PreviewBlockBox {
  if (dir === "north") {
    return box(0, 1, 0, 1, 0, 0.1875);
  }
  if (dir === "south") {
    return box(0, 1, 0, 1, 0.8125, 1);
  }
  if (dir === "east") {
    return box(0.8125, 1, 0, 1, 0, 1);
  }
  return box(0, 0.1875, 0, 1, 0, 1);
}

function applyY(boxValue: PreviewBlockBox, y0: number, y1: number): PreviewBlockBox {
  return { ...boxValue, y0, y1 };
}

function stairsBoxes(props: Record<string, string>): PreviewBlockBox[] {
  const facing = props.facing ?? "north";
  const top = props.half === "top";
  const shape = props.shape ?? "straight";
  const baseY: [number, number] = top ? [0.5, 1] : [0, 0.5];
  const stepY: [number, number] = top ? [0, 0.5] : [0.5, 1];
  const front = halfRect(facing);
  const left = halfRect(FACING_LEFT[facing] ?? "west");
  const right = halfRect(FACING_RIGHT[facing] ?? "east");
  const boxes: PreviewBlockBox[] = [applyY(fullBox(), baseY[0], baseY[1])];
  if (shape === "inner_left") {
    boxes.push(applyY(left, stepY[0], stepY[1]));
    boxes.push(applyY(front, stepY[0], stepY[1]));
  } else if (shape === "inner_right") {
    boxes.push(applyY(right, stepY[0], stepY[1]));
    boxes.push(applyY(front, stepY[0], stepY[1]));
  } else if (shape === "outer_left" || shape === "outer_right") {
    const side = shape === "outer_left" ? left : right;
    const x0 = Math.max(front.x0, side.x0);
    const x1 = Math.min(front.x1, side.x1);
    const z0 = Math.max(front.z0, side.z0);
    const z1 = Math.min(front.z1, side.z1);
    boxes.push(applyY(box(x0, x1, 0, 1, z0, z1), stepY[0], stepY[1]));
  } else {
    boxes.push(applyY(front, stepY[0], stepY[1]));
  }
  return boxes;
}

function trapdoorBoxes(props: Record<string, string>): PreviewBlockBox[] {
  const facing = props.facing ?? "north";
  const top = props.half === "top";
  const open = props.open === "true";
  if (!open) {
    const plateY: [number, number] = top ? [0.8125, 1] : [0, 0.1875];
    return [box(0, 1, plateY[0], plateY[1], 0, 1)];
  }
  const back = FACING_BACK[facing] ?? "south";
  const half = edgePanel(back);
  return [applyY(half, 0, 1)];
}

function doorBoxes(props: Record<string, string>): PreviewBlockBox[] {
  const facing = props.facing ?? "north";
  const open = props.open === "true";
  const hinge = props.hinge === "right" ? "right" : "left";
  if (!open) {
    const panel = edgePanel(FACING_BACK[facing] ?? "south");
    return [applyY(panel, 0, 1)];
  }
  const side = hinge === "left" ? FACING_LEFT[facing] ?? "west" : FACING_RIGHT[facing] ?? "east";
  const panel = edgePanel(side);
  return [applyY(panel, 0, 1)];
}

function fenceGateBoxes(props: Record<string, string>): PreviewBlockBox[] {
  const facing = props.facing ?? "north";
  const open = props.open === "true";
  const height = props.in_wall === "true" ? 0.9375 : 1;
  const horizontal = facing === "north" || facing === "south";
  if (!open) {
    return horizontal
      ? [box(0, 1, 0, height, 0.4375, 0.5625)]
      : [box(0.4375, 0.5625, 0, height, 0, 1)];
  }
  const towardPositive = facing === "south" || facing === "east";
  const from = towardPositive ? 0.5 : 0;
  const to = towardPositive ? 1 : 0.5;
  return horizontal
    ? [
        box(0, 0.1875, 0, height, from, to),
        box(0.8125, 1, 0, height, from, to),
      ]
    : [
        box(from, to, 0, height, 0, 0.1875),
        box(from, to, 0, height, 0.8125, 1),
      ];
}

function fenceBoxes(props: Record<string, string>): PreviewBlockBox[] {
  const boxes: PreviewBlockBox[] = [box(0.375, 0.625, 0, 1.5, 0.375, 0.625)];
  const rail = { y0: 0.375, y1: 0.9375 };
  if (connected(props, "east")) boxes.push({ x0: 0.625, x1: 1, z0: 0.4375, z1: 0.5625, ...rail });
  if (connected(props, "west")) boxes.push({ x0: 0, x1: 0.375, z0: 0.4375, z1: 0.5625, ...rail });
  if (connected(props, "south")) boxes.push({ x0: 0.4375, x1: 0.5625, z0: 0.625, z1: 1, ...rail });
  if (connected(props, "north")) boxes.push({ x0: 0.4375, x1: 0.5625, z0: 0, z1: 0.375, ...rail });
  return boxes;
}

function wallBoxes(props: Record<string, string>): PreviewBlockBox[] {
  const boxes: PreviewBlockBox[] = [box(0.25, 0.75, 0, 1.5, 0.25, 0.75)];
  const sides: Array<["north" | "east" | "south" | "west", number, number]> = [
    ["east", 0.75, 1],
    ["west", 0, 0.25],
    ["south", 0.75, 1],
    ["north", 0, 0.25],
  ];
  for (const [name, from, to] of sides) {
    const side = wallSide(props, name);
    if (side === "none") {
      continue;
    }
    const y1 = side === "tall" ? 1.5 : 0.8125;
    if (name === "east" || name === "west") {
      boxes.push({ x0: from, x1: to, y0: 0, y1, z0: 0.375, z1: 0.625 });
    } else {
      boxes.push({ x0: 0.375, x1: 0.625, y0: 0, y1, z0: from, z1: to });
    }
  }
  return boxes;
}

function paneBoxes(props: Record<string, string>, bars: boolean): PreviewBlockBox[] {
  const boxes: PreviewBlockBox[] = [];
  const xConnected = connected(props, "east") || connected(props, "west");
  const zConnected = connected(props, "north") || connected(props, "south");
  const thickness = bars ? 0.0625 : 0.03125;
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

function ladderBoxes(props: Record<string, string>): PreviewBlockBox[] {
  const facing = props.facing ?? "north";
  if (facing === "north") return [box(0, 1, 0, 1, 0, 0.125)];
  if (facing === "south") return [box(0, 1, 0, 1, 0.875, 1)];
  if (facing === "east") return [box(0.875, 1, 0, 1, 0, 1)];
  return [box(0, 0.125, 0, 1, 0, 1)];
}

function torchBoxes(props: Record<string, string>, wall: boolean): PreviewBlockBox[] {
  const y0 = wall ? 0.2 : 0;
  const y1 = wall ? 0.8 : 0.625;
  if (!wall) {
    return [box(0.4375, 0.5625, 0, 0.625, 0.4375, 0.5625)];
  }
  const facing = props.facing ?? "north";
  if (facing === "north") return [box(0.4375, 0.5625, y0, y1, 0, 0.3125)];
  if (facing === "south") return [box(0.4375, 0.5625, y0, y1, 0.6875, 1)];
  if (facing === "east") return [box(0.6875, 1, y0, y1, 0.4375, 0.5625)];
  return [box(0, 0.3125, y0, y1, 0.4375, 0.5625)];
}

function smallCenterBox(width: number, y0: number, y1: number): PreviewBlockBox {
  const inset = (1 - width) / 2;
  return box(inset, 1 - inset, y0, y1, inset, 1 - inset);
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
  if (/_pressure_plate$/.test(base)) {
    return [{ x0: 0.0625, x1: 0.9375, y0: 0, y1: 0.0625, z0: 0.0625, z1: 0.9375 }];
  }
  if (/_stairs$/.test(base)) {
    return stairsBoxes(props);
  }
  if (/_trapdoor$/.test(base)) {
    return trapdoorBoxes(props);
  }
  if (/_door$/.test(base)) {
    return doorBoxes(props);
  }
  if (/_fence_gate$/.test(base)) {
    return fenceGateBoxes(props);
  }
  if (/_fence$/.test(base)) {
    return fenceBoxes(props);
  }
  if (/_wall$/.test(base)) {
    return wallBoxes(props);
  }
  if (/_pane$/.test(base)) {
    return paneBoxes(props, false);
  }
  if (/_bars$/.test(base)) {
    return paneBoxes(props, true);
  }
  if (base === "minecraft:ladder") {
    return ladderBoxes(props);
  }
  if (base === "minecraft:torch" || base === "minecraft:soul_torch") {
    return torchBoxes(props, false);
  }
  if (base === "minecraft:wall_torch" || base === "minecraft:soul_wall_torch") {
    return torchBoxes(props, true);
  }
  if (base === "minecraft:chain") {
    return [smallCenterBox(0.25, 0, 1)];
  }
  if (base === "minecraft:lantern" || base === "minecraft:soul_lantern") {
    return [smallCenterBox(0.375, 0.125, 0.75)];
  }
  if (/_button$/.test(base)) {
    const facing = props.facing ?? "north";
    const face = halfRect(facing);
    return [applyY(face, 0.375, 0.625)];
  }
  if (/_lever$/.test(base)) {
    return [smallCenterBox(0.25, 0.125, 0.875)];
  }
  if (/_sign$/.test(base) || /_banner$/.test(base)) {
    const facing = props.facing ?? "north";
    const face = halfRect(facing);
    return [applyY(face, 0.125, 0.9375)];
  }
  if (base.startsWith("minecraft:potted_")) {
    return [box(0.3125, 0.6875, 0, 0.625, 0.3125, 0.6875)];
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
