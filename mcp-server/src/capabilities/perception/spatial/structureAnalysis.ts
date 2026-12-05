import { baseBlockId, isAirBlock } from "../../build/blockSpec.js";

export interface StructureFloor {
  y: number;
  role: "floor" | "roof";
  fillRatio: number;
  interiorFillRatio: number;
  clearanceAbove: number | null;
  dominantBlock: string;
}

export interface StructureOpening {
  kind: "door" | "window" | "opening";
  from: [number, number, number];
  to: [number, number, number];
  width: number;
  height: number;
  materials: string[];
}

export interface StructureFacade {
  side: "north" | "south" | "east" | "west";
  axis: "x" | "z";
  coord: number;
  width: number;
  height: number;
  fillRatio: number;
  dominantBlock: string | null;
  openings: StructureOpening[];
}

export interface MaterialCount {
  block: string;
  count: number;
}

export interface StructureAnalysis {
  bbox: {
    minX: number;
    minY: number;
    minZ: number;
    maxX: number;
    maxY: number;
    maxZ: number;
  } | null;
  dimensions: [number, number, number];
  nonAirBlocks: number;
  floors: StructureFloor[];
  facades: StructureFacade[];
  materials: {
    floor: MaterialCount[];
    wall: MaterialCount[];
    roof: MaterialCount[];
    openings: MaterialCount[];
    other: MaterialCount[];
  };
}

export interface StructureAnalysisInput {
  from: [number, number, number];
  to: [number, number, number];
  blockTable: string[];
  cells: Array<[number, number, number, number]>;
}

function isGlassLike(base: string): boolean {
  return base.includes("glass") || base.endsWith("_bars");
}

function isDoorLike(base: string): boolean {
  return (base.endsWith("_door") && !base.endsWith("_trapdoor")) || base.endsWith("_fence_gate");
}

function isOpeningBlock(base: string | undefined): boolean {
  if (!base || isAirBlock(base)) return true;
  return isGlassLike(base) || isDoorLike(base);
}

function topCounts(map: Map<string, number>, limit = 8): MaterialCount[] {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([block, count]) => ({ block, count }));
}

function inc(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

export function analyzeStructure(input: StructureAnalysisInput): StructureAnalysis {
  const grid = new Map<string, string>();
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  for (let i = 0; i < input.cells.length; i++) {
    const [x, y, z, idx] = input.cells[i];
    const spec = input.blockTable[idx];
    if (typeof spec !== "string" || isAirBlock(spec)) continue;
    const base = baseBlockId(spec);
    grid.set(`${x},${y},${z}`, base);
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }

  if (grid.size === 0) {
    return {
      bbox: null,
      dimensions: [0, 0, 0],
      nonAirBlocks: 0,
      floors: [],
      facades: [],
      materials: { floor: [], wall: [], roof: [], openings: [], other: [] },
    };
  }

  const width = maxX - minX + 1;
  const height = maxY - minY + 1;
  const depth = maxZ - minZ + 1;
  const footprintArea = width * depth;
  const interiorArea = Math.max(1, Math.max(0, width - 2) * Math.max(0, depth - 2));
  const hasInterior = width >= 3 && depth >= 3;

  // 1. Detect horizontal floor / roof slabs by Y-level fill density
  const rawFloors: Array<{
    y: number;
    fillRatio: number;
    interiorFillRatio: number;
    dominantBlock: string;
    counts: Map<string, number>;
  }> = [];

  for (let y = minY; y <= maxY; y++) {
    let solidTotal = 0;
    let solidInterior = 0;
    const counts = new Map<string, number>();
    for (let x = minX; x <= maxX; x++) {
      for (let z = minZ; z <= maxZ; z++) {
        const base = grid.get(`${x},${y},${z}`);
        if (!base || isOpeningBlock(base)) continue;
        solidTotal++;
        inc(counts, base);
        if (hasInterior && x > minX && x < maxX && z > minZ && z < maxZ) {
          solidInterior++;
        }
      }
    }
    const fillRatio = solidTotal / footprintArea;
    const interiorFillRatio = hasInterior ? solidInterior / interiorArea : fillRatio;
    if (interiorFillRatio >= 0.5 || fillRatio >= 0.55) {
      const dom = topCounts(counts, 1)[0]?.block ?? "minecraft:stone";
      rawFloors.push({
        y,
        fillRatio: Number(fillRatio.toFixed(3)),
        interiorFillRatio: Number(interiorFillRatio.toFixed(3)),
        dominantBlock: dom,
        counts,
      });
    }
  }

  // Collapse adjacent thick slab layers (keep the top surface of consecutive layers)
  const mergedFloors: typeof rawFloors = [];
  for (const fl of rawFloors) {
    const prev = mergedFloors[mergedFloors.length - 1];
    if (prev && fl.y === prev.y + 1 && fl.interiorFillRatio >= 0.5) {
      // Keep higher slab surface for thick floors, or keep both if top is roof
      mergedFloors[mergedFloors.length - 1] = fl;
    } else {
      mergedFloors.push(fl);
    }
  }

  const floors: StructureFloor[] = mergedFloors.map((fl, i) => {
    const next = mergedFloors[i + 1];
    const isTop = i === mergedFloors.length - 1 && mergedFloors.length > 1 && fl.y >= maxY - 2;
    return {
      y: fl.y,
      role: isTop ? "roof" : "floor",
      fillRatio: fl.fillRatio,
      interiorFillRatio: fl.interiorFillRatio,
      clearanceAbove: next ? Math.max(0, next.y - fl.y - 1) : null,
      dominantBlock: fl.dominantBlock,
    };
  });

  const floorYSet = new Set(floors.filter((f) => f.role === "floor").map((f) => f.y));
  const roofStartY = floors.find((f) => f.role === "roof")?.y ?? (maxY - Math.min(2, Math.floor(height / 4)));

  // 2. Analyze four exterior facades and detect openings (windows / doors)
  const facadeSpecs: Array<{
    side: "north" | "south" | "east" | "west";
    axis: "x" | "z";
    coord: number;
    uMin: number;
    uMax: number;
    toXYZ: (u: number, y: number) => [number, number, number];
  }> = [
    { side: "north", axis: "z", coord: minZ, uMin: minX, uMax: maxX, toXYZ: (u, y) => [u, y, minZ] },
    { side: "south", axis: "z", coord: maxZ, uMin: minX, uMax: maxX, toXYZ: (u, y) => [u, y, maxZ] },
    { side: "west", axis: "x", coord: minX, uMin: minZ, uMax: maxZ, toXYZ: (u, y) => [minX, y, u] },
    { side: "east", axis: "x", coord: maxX, uMin: minZ, uMax: maxZ, toXYZ: (u, y) => [maxX, y, u] },
  ];

  const wallMinY = floors.length > 0 ? floors[0].y + 1 : minY;
  const wallMaxY = Math.max(wallMinY, roofStartY - 1);

  const facades: StructureFacade[] = [];
  for (const spec of facadeSpecs) {
    const fWidth = spec.uMax - spec.uMin + 1;
    const fHeight = maxY - minY + 1;
    const wallCounts = new Map<string, number>();
    let solidCells = 0;

    for (let y = minY; y <= maxY; y++) {
      for (let u = spec.uMin; u <= spec.uMax; u++) {
        const [x, yy, z] = spec.toXYZ(u, y);
        const base = grid.get(`${x},${yy},${z}`);
        if (base && !isOpeningBlock(base)) {
          solidCells++;
          inc(wallCounts, base);
        }
      }
    }

    // 2D connected components of opening cells inside the wall vertical band (excluding outer corners)
    const openings: StructureOpening[] = [];
    const visited = new Set<string>();
    const uInnerMin = spec.uMin + (fWidth >= 3 ? 1 : 0);
    const uInnerMax = spec.uMax - (fWidth >= 3 ? 1 : 0);

    for (let y = wallMinY; y <= wallMaxY; y++) {
      for (let u = uInnerMin; u <= uInnerMax; u++) {
        const k = `${u},${y}`;
        if (visited.has(k)) continue;
        const [x, yy, z] = spec.toXYZ(u, y);
        const base = grid.get(`${x},${yy},${z}`);
        if (!isOpeningBlock(base)) continue;

        // BFS 2D opening cluster
        const queue: Array<[number, number]> = [[u, y]];
        visited.add(k);
        let head = 0;
        let oMinU = u, oMaxU = u, oMinY = y, oMaxY = y;
        const mats = new Set<string>();
        let touchesFloor = false;
        let hasGlass = false;
        let hasDoor = false;

        while (head < queue.length) {
          const [cu, cy] = queue[head++];
          const [cx, cyy, cz] = spec.toXYZ(cu, cy);
          const cb = grid.get(`${cx},${cyy},${cz}`);
          if (cb) {
            mats.add(cb);
            if (isGlassLike(cb)) hasGlass = true;
            if (isDoorLike(cb)) hasDoor = true;
          }
          if (floorYSet.has(cy - 1) || cy === wallMinY) touchesFloor = true;
          if (cu < oMinU) oMinU = cu;
          if (cu > oMaxU) oMaxU = cu;
          if (cy < oMinY) oMinY = cy;
          if (cy > oMaxY) oMaxY = cy;

          for (const [du, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const nu = cu + du;
            const ny = cy + dy;
            if (nu < uInnerMin || nu > uInnerMax || ny < wallMinY || ny > wallMaxY) continue;
            const nk = `${nu},${ny}`;
            if (visited.has(nk)) continue;
            const [nx, nyy, nz] = spec.toXYZ(nu, ny);
            if (!isOpeningBlock(grid.get(`${nx},${nyy},${nz}`))) continue;
            visited.add(nk);
            queue.push([nu, ny]);
          }
        }

        const oW = oMaxU - oMinU + 1;
        const oH = oMaxY - oMinY + 1;
        // Skip full-facade empty bands (e.g. open porch or missing wall)
        if (oW >= fWidth - 1 && oH >= wallMaxY - wallMinY + 1) continue;
        const kind: "door" | "window" | "opening" =
          hasDoor || (touchesFloor && oH >= 2 && oW <= 3 && !hasGlass)
            ? "door"
            : hasGlass || (!touchesFloor && oH >= 1)
              ? "window"
              : "opening";
        openings.push({
          kind,
          from: spec.toXYZ(oMinU, oMinY),
          to: spec.toXYZ(oMaxU, oMaxY),
          width: oW,
          height: oH,
          materials: [...mats].sort(),
        });
      }
    }

    facades.push({
      side: spec.side,
      axis: spec.axis,
      coord: spec.coord,
      width: fWidth,
      height: fHeight,
      fillRatio: Number((solidCells / (fWidth * fHeight)).toFixed(3)),
      dominantBlock: topCounts(wallCounts, 1)[0]?.block ?? null,
      openings,
    });
  }

  // 3. Classify materials by architectural part
  const floorMats = new Map<string, number>();
  const wallMats = new Map<string, number>();
  const roofMats = new Map<string, number>();
  const openingMats = new Map<string, number>();
  const otherMats = new Map<string, number>();

  for (const [key, base] of grid.entries()) {
    const [xs, ys, zs] = key.split(",");
    const x = Number(xs), y = Number(ys), z = Number(zs);
    const onFacade = x === minX || x === maxX || z === minZ || z === maxZ;

    if (isGlassLike(base) || isDoorLike(base)) {
      inc(openingMats, base);
    } else if (y >= roofStartY) {
      inc(roofMats, base);
    } else if (floorYSet.has(y)) {
      inc(floorMats, base);
    } else if (onFacade) {
      inc(wallMats, base);
    } else {
      inc(otherMats, base);
    }
  }

  return {
    bbox: { minX, minY, minZ, maxX, maxY, maxZ },
    dimensions: [width, height, depth],
    nonAirBlocks: grid.size,
    floors,
    facades,
    materials: {
      floor: topCounts(floorMats),
      wall: topCounts(wallMats),
      roof: topCounts(roofMats),
      openings: topCounts(openingMats),
      other: topCounts(otherMats),
    },
  };
}

export function formatStructureAnalysis(analysis: StructureAnalysis): string {
  if (!analysis.bbox) {
    return "No non-air blocks found in the queried region.";
  }
  const { minX, minY, minZ, maxX, maxY, maxZ } = analysis.bbox;
  const [w, h, d] = analysis.dimensions;
  const lines: string[] = [];
  lines.push(
    `Structure bbox [${minX},${minY},${minZ}]..[${maxX},${maxY},${maxZ}] (${w}x${h}x${d}, ${analysis.nonAirBlocks} blocks)`,
  );

  if (analysis.floors.length > 0) {
    lines.push("Levels:");
    for (const fl of analysis.floors) {
      const clear = fl.clearanceAbove !== null ? `, clearance=${fl.clearanceAbove}` : "";
      lines.push(
        `  y=${fl.y} (${fl.role}, fill=${Math.round(fl.fillRatio * 100)}%, main=${fl.dominantBlock}${clear})`,
      );
    }
  }

  lines.push("Facades:");
  for (const f of analysis.facades) {
    const opSummary =
      f.openings.length > 0
        ? f.openings
            .map(
              (o) =>
                `${o.kind}[${o.from.join(",")}..${o.to.join(",")}] (${o.width}x${o.height})`,
            )
            .join(", ")
        : "none";
    lines.push(
      `  ${f.side} (${f.axis}=${f.coord}, fill=${Math.round(f.fillRatio * 100)}%, main=${f.dominantBlock ?? "none"}): openings=${opSummary}`,
    );
  }

  const fmtMats = (arr: MaterialCount[]) =>
    arr.slice(0, 4).map((m) => `${m.block.replace(/^minecraft:/, "")}(${m.count})`).join(", ") || "none";
  lines.push("Materials:");
  lines.push(`  floor: ${fmtMats(analysis.materials.floor)}`);
  lines.push(`  wall: ${fmtMats(analysis.materials.wall)}`);
  lines.push(`  roof: ${fmtMats(analysis.materials.roof)}`);
  lines.push(`  openings: ${fmtMats(analysis.materials.openings)}`);
  if (analysis.materials.other.length > 0) {
    lines.push(`  other: ${fmtMats(analysis.materials.other)}`);
  }
  return lines.join("\n");
}
