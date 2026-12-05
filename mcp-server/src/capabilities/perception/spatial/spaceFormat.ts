import type { SpaceCavitiesQueryResult, SpaceRadarQueryResult } from "../../../core/protocol.js";

/** Format an egocentric 8-direction radar scan into compact, LLM-friendly text. */
export function formatSpaceRadar(result: SpaceRadarQueryResult): string {
  const [cx, cy, cz] = result.center;
  const lines: string[] = [
    `# Space Radar center=[${cx},${cy},${cz}] radius=${result.radius} (${result.dimension})`,
    "Sectors:",
  ];

  for (const s of result.sectors) {
    const parts: string[] = [];
    if (s.wallDist !== undefined) {
      parts.push(`wall ${s.wallDist}m (${s.wallBlock ?? "solid"})`);
    } else {
      parts.push(`open >=${result.radius}m`);
    }
    if (s.opening !== undefined && s.openingDist !== undefined) {
      parts.push(`${s.opening}@${s.openingDist}m`);
    }
    if (s.dropDist !== undefined && s.dropDepth !== undefined) {
      parts.push(`drop -${s.dropDepth}m@${s.dropDist}m`);
    }
    if (s.hazard !== undefined && s.hazardDist !== undefined) {
      parts.push(`hazard:${s.hazard}@${s.hazardDist}m`);
    }
    lines.push(`  ${s.dir.padEnd(2, " ")}: ${parts.join(", ")}`);
  }

  const poiEntries = Object.entries(result.pois ?? {});
  if (poiEntries.length > 0) {
    lines.push("Nearby POIs:");
    for (const [cat, group] of poiEntries) {
      const items = group.nearest
        .map((h) => `${h.block}@[${h.pos[0]},${h.pos[1]},${h.pos[2]}](${h.dist}m)`)
        .join(", ");
      const extra = group.count > group.nearest.length ? ` (+${group.count - group.nearest.length} more)` : "";
      lines.push(`  ${cat} (${group.count}): ${items}${extra}`);
    }
  } else {
    lines.push("Nearby POIs: none");
  }

  if (result.warning) {
    lines.push(`# Note: ${result.warning}`);
  }
  return lines.join("\n");
}

/** Format 3D walkable air cavities and portal/stair connectivity into compact text. */
export function formatSpaceCavities(result: SpaceCavitiesQueryResult): string {
  const [x1, y1, z1] = result.from;
  const [x2, y2, z2] = result.to;
  const lines: string[] = [
    `# 3D Spaces [${x1},${y1},${z1}]..[${x2},${y2},${z2}] (${result.dimension}) | ` +
      `${result.spaces.length}/${result.totalSpaces} spaces` +
      (result.playerInSpace ? ` | player in ${result.playerInSpace}` : ""),
  ];

  if (result.spaces.length === 0) {
    lines.push("(no walkable spaces found)");
  } else {
    lines.push("Spaces:");
    for (const sp of result.spaces) {
      const tag = sp.outdoor ? "outdoor" : "indoor";
      const floor = sp.floor ? `, floor=${sp.floor}` : "";
      const here = result.playerInSpace === sp.id ? " [YOU]" : "";
      lines.push(
        `  ${sp.id}${here} (${tag}): [${sp.from[0]},${sp.from[1]},${sp.from[2]}]..[${sp.to[0]},${sp.to[1]},${sp.to[2]}] ` +
          `cells=${sp.cells}, clearance=${sp.avgClearance}, light=${sp.avgLight}${floor}`,
      );
      if (sp.portals && sp.portals.length > 0) {
        lines.push(`    portals: ${sp.portals.join(", ")}`);
      }
      if (sp.pois && sp.pois.length > 0) {
        lines.push(`    pois: ${sp.pois.join(", ")}`);
      }
    }
  }

  if (result.links.length > 0) {
    lines.push("Links:");
    for (const link of result.links) {
      lines.push(`  ${link.from} <-> ${link.to} via ${link.via} @[${link.pos[0]},${link.pos[1]},${link.pos[2]}]`);
    }
  }

  if (result.truncated) {
    lines.push(`# Note: showing largest ${result.spaces.length} of ${result.totalSpaces} spaces.`);
  }
  if (result.warning) {
    lines.push(`# Note: ${result.warning}`);
  }
  return lines.join("\n");
}
