import { normalizeBlockKey } from "./cuboidMerge.js";

export type SliceAxis = "y" | "x" | "z";

export interface AsciiSlicesOptions {
  from: [number, number, number];
  to: [number, number, number];
  blockTable: string[];
  cells: Array<[number, number, number, number]>;
  axis?: SliceAxis;
  stride?: number;
  simplifyState?: boolean;
  playerPos?: [number, number, number];
  maxLayers?: number;
}

export interface AsciiSliceRun {
  fromCoord: number;
  toCoord: number;
  rows: string[];
}

export interface AsciiSlicesResult {
  axis: SliceAxis;
  stride: number;
  legend: Record<string, string>;
  runs: AsciiSliceRun[];
  totalLayers: number;
  truncatedLayers: boolean;
  text: string;
}

const PREFERRED_SYMBOLS: Array<{ test: (name: string) => boolean; char: string }> = [
  { test: (n) => n === "water" || n.includes("water"), char: "~" },
  { test: (n) => n === "lava" || n.includes("lava"), char: "L" },
  { test: (n) => n.includes("door"), char: "D" },
  { test: (n) => n.includes("chest") || n.includes("barrel") || n.includes("shulker"), char: "C" },
  { test: (n) => n.includes("glass"), char: "G" },
  { test: (n) => n.includes("stairs"), char: "S" },
  { test: (n) => n.includes("slab"), char: "=" },
  { test: (n) => n.includes("torch") || n.includes("lantern") || n.includes("glowstone"), char: "*" },
  { test: (n) => n.includes("bed"), char: "B" },
  { test: (n) => n.includes("crafting_table") || n.includes("furnace") || n.includes("anvil"), char: "K" },
  { test: (n) => n.includes("fence") || n.includes("wall") || n.includes("iron_bars"), char: "+" },
  { test: (n) => n.includes("ladder") || n.includes("vine"), char: "H" },
  { test: (n) => n.includes("planks"), char: "P" },
  { test: (n) => n.includes("log") || n.includes("wood"), char: "W" },
  { test: (n) => n.includes("leaves"), char: "T" },
  { test: (n) => n.includes("grass_block") || n.includes("dirt") || n.includes("sand"), char: "," },
  { test: (n) => n.includes("brick") || n.includes("stone") || n.includes("cobble") || n.includes("deepslate"), char: "#" },
];

const FALLBACK_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789%&$!^";

function assignLegend(counts: Map<string, number>): { blockToChar: Map<string, string>; legend: Record<string, string> } {
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const used = new Set<string>([".", "@", "?"]);
  const blockToChar = new Map<string, string>();
  const legend: Record<string, string> = { ".": "air" };

  for (const [block] of sorted) {
    let chosen: string | null = null;
    for (const rule of PREFERRED_SYMBOLS) {
      if (!used.has(rule.char) && rule.test(block)) {
        chosen = rule.char;
        break;
      }
    }
    if (!chosen) {
      for (const ch of FALLBACK_CHARS) {
        if (!used.has(ch)) {
          chosen = ch;
          break;
        }
      }
    }
    if (!chosen) {
      chosen = "?";
    }
    used.add(chosen);
    blockToChar.set(block, chosen);
    if (chosen === "?") {
      legend["?"] = legend["?"] ? `${legend["?"]}, ${block}` : block;
    } else {
      legend[chosen] = block;
    }
  }
  return { blockToChar, legend };
}

/**
 * Render 3D voxel cells into 2D ASCII slices along Y (plan view) or X/Z (cross-sections),
 * merging consecutive identical slices via vertical/axial RLE.
 */
export function renderAsciiSlices(options: AsciiSlicesOptions): AsciiSlicesResult {
  const axis: SliceAxis = options.axis ?? "y";
  const simplifyState = options.simplifyState ?? true;
  const maxLayers = options.maxLayers ?? 32;

  const minX = Math.min(options.from[0], options.to[0]);
  const maxX = Math.max(options.from[0], options.to[0]);
  const minY = Math.min(options.from[1], options.to[1]);
  const maxY = Math.max(options.from[1], options.to[1]);
  const minZ = Math.min(options.from[2], options.to[2]);
  const maxZ = Math.max(options.from[2], options.to[2]);

  // Axis mapping:
  // axis="y": slice=Y (low->high), col=X (min->max), row=Z (min->max)
  // axis="z": slice=Z (min->max), col=X (min->max), row=Y (max->min, top-down visually!)
  // axis="x": slice=X (min->max), col=Z (min->max), row=Y (max->min, top-down visually!)
  const spanCol = axis === "x" ? maxZ - minZ + 1 : maxX - minX + 1;
  const spanRow = axis === "y" ? maxZ - minZ + 1 : maxY - minY + 1;
  const autoStride = Math.max(1, Math.ceil(Math.max(spanCol, spanRow) / 32));
  const stride = Math.max(1, options.stride ?? autoStride);

  // Build normalized lookup and counts
  const cellMap = new Map<string, string>();
  const counts = new Map<string, number>();
  for (let i = 0; i < options.cells.length; i++) {
    const [x, y, z, idx] = options.cells[i];
    if (x < minX || x > maxX || y < minY || y > maxY || z < minZ || z > maxZ) {
      continue;
    }
    const raw = options.blockTable[idx];
    if (!raw) {
      continue;
    }
    const key = normalizeBlockKey(raw, simplifyState);
    cellMap.set(`${x},${y},${z}`, key);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const { blockToChar, legend } = assignLegend(counts);

  const playerBlock: [number, number, number] | null = options.playerPos
    ? [Math.floor(options.playerPos[0]), Math.floor(options.playerPos[1]), Math.floor(options.playerPos[2])]
    : null;
  let playerMarked = false;

  const sliceMin = axis === "y" ? minY : axis === "z" ? minZ : minX;
  const sliceMax = axis === "y" ? maxY : axis === "z" ? maxZ : maxX;
  const colMin = axis === "x" ? minZ : minX;
  const colMax = axis === "x" ? maxZ : maxX;
  const rowMin = axis === "y" ? minZ : minY;
  const rowMax = axis === "y" ? maxZ : maxY;
  const rowTopDown = axis !== "y";

  const colCoords: number[] = [];
  for (let c = colMin; c <= colMax; c += stride) {
    colCoords.push(c);
  }
  const rowCoords: number[] = [];
  if (rowTopDown) {
    for (let r = rowMax; r >= rowMin; r -= stride) {
      rowCoords.push(r);
    }
  } else {
    for (let r = rowMin; r <= rowMax; r += stride) {
      rowCoords.push(r);
    }
  }

  const rawLayers: Array<{ coord: number; rows: string[]; signature: string }> = [];
  for (let s = sliceMin; s <= sliceMax; s += stride) {
    const rows: string[] = [];
    for (const r of rowCoords) {
      let line = "";
      for (const c of colCoords) {
        const x = axis === "x" ? s : c;
        const y = axis === "y" ? s : r;
        const z = axis === "z" ? s : axis === "y" ? r : c;
        if (
          playerBlock &&
          Math.abs(playerBlock[0] - x) < stride &&
          Math.abs(playerBlock[1] - y) < stride &&
          Math.abs(playerBlock[2] - z) < stride
        ) {
          line += "@";
          playerMarked = true;
          continue;
        }
        const block = cellMap.get(`${x},${y},${z}`);
        line += block ? (blockToChar.get(block) ?? "?") : ".";
      }
      rows.push(line);
    }
    rawLayers.push({ coord: s, rows, signature: rows.join("\n") });
  }

  if (playerMarked) {
    legend["@"] = "player";
  }

  // Merge consecutive identical slices (RLE)
  const allRuns: AsciiSliceRun[] = [];
  for (const layer of rawLayers) {
    const prev = allRuns[allRuns.length - 1];
    if (prev && prev.rows.join("\n") === layer.signature) {
      prev.toCoord = layer.coord;
    } else {
      allRuns.push({ fromCoord: layer.coord, toCoord: layer.coord, rows: layer.rows });
    }
  }

  const truncatedLayers = allRuns.length > maxLayers;
  const runs = truncatedLayers ? allRuns.slice(0, maxLayers) : allRuns;

  const colAxisName = axis === "x" ? "Z" : "X";
  const rowAxisName = axis === "y" ? "Z" : "Y";
  const rowDir = rowTopDown ? `${rowMax}..${rowMin} (top->bottom)` : `${rowMin}..${rowMax} (N->S)`;
  const colDir = `${colMin}..${colMax} (${colAxisName === "X" ? "W->E" : "N->S"})`;

  const legendPairs = Object.entries(legend).map(([ch, name]) => `${ch}=${name}`);
  const lines: string[] = [
    `# Slices axis=${axis.toUpperCase()} [${minX},${minY},${minZ}]..[${maxX},${maxY},${maxZ}]` +
      (stride > 1 ? ` (stride=${stride})` : "") +
      ` | cols ${colAxisName}:${colDir} | rows ${rowAxisName}:${rowDir}`,
    `# Legend: ${legendPairs.join("  ")}`,
  ];

  const rowLabelWidth = Math.max(String(rowMin).length, String(rowMax).length);
  for (const run of runs) {
    const layerCount = Math.floor((run.toCoord - run.fromCoord) / stride) + 1;
    const label =
      run.fromCoord === run.toCoord
        ? `${axis}=${run.fromCoord}`
        : `${axis}=${run.fromCoord}..${run.toCoord} (${layerCount} identical layers)`;
    lines.push(`\n[${label}]`);
    for (let i = 0; i < run.rows.length; i++) {
      const rLabel = String(rowCoords[i]).padStart(rowLabelWidth, " ");
      lines.push(`${rLabel} ${run.rows[i]}`);
    }
  }

  if (truncatedLayers) {
    lines.push(`\n... (${allRuns.length - runs.length} more slice groups omitted; narrow region or raise maxLayers)`);
  }

  return {
    axis,
    stride,
    legend,
    runs,
    totalLayers: allRuns.length,
    truncatedLayers,
    text: lines.join("\n"),
  };
}
