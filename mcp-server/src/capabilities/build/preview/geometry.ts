import { baseBlockId } from "../blockSpec.js";
import type { Bounds, Op } from "../../../core/domain.js";

/**
 * Block geometry models: per-family sub-block boxes (stairs, trapdoors, doors,
 * fences, panes, …) used by the preview renderers.
 */

export function boundsOf(ops: Op[]): Bounds | null {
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

/**
 * Fixed biome tint for blocks whose texture is grayscale and tinted at render
 * time (leaves, vines). The palette averages the raw texture, so without a tint
 * leaves would render as grey blocks in the offline preview.
 */
export function previewBlockTint(spec: string): string | null {
  const base = baseBlockId(spec);
  if (base.endsWith("_leaves")) {
    return "#5c9436";
  }
  if (base === "minecraft:vine" || base === "minecraft:glow_lichen") {
    return "#4d7a2b";
  }
  if (base === "minecraft:lily_pad") {
    return "#3f7a2a";
  }
  if (base === "minecraft:sugar_cane" || base === "minecraft:grass_block" || base === "minecraft:grass") {
    return "#6aa84f";
  }
  return null;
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
