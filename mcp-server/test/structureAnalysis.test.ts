import test from "node:test";
import assert from "node:assert/strict";
import {
  analyzeStructure,
  formatStructureAnalysis,
} from "../src/capabilities/perception/spatial/structureAnalysis.js";

test("analyzeStructure identifies floors, roof, facade openings and materials", () => {
  // Build a 7x6x7 two-level house (x:0..6, y:0..5, z:0..6)
  // y=0: cobblestone floor, y=5: oak_planks roof, walls y=1..4: stone_bricks
  // south facade (z=6): 1x2 door opening at x=3, y=1..2
  // east facade (x=6): 2x2 glass_pane window at z=2..3, y=2..3
  const blockTable = [
    "minecraft:cobblestone",
    "minecraft:stone_bricks",
    "minecraft:oak_planks",
    "minecraft:glass_pane",
    "minecraft:oak_door[half=lower]",
    "minecraft:oak_door[half=upper]",
  ];
  const cells: Array<[number, number, number, number]> = [];
  for (let y = 0; y <= 5; y++) {
    for (let x = 0; x <= 6; x++) {
      for (let z = 0; z <= 6; z++) {
        if (y === 0) {
          cells.push([x, y, z, 0]);
        } else if (y === 5) {
          cells.push([x, y, z, 2]);
        } else {
          const onWall = x === 0 || x === 6 || z === 0 || z === 6;
          if (!onWall) continue;
          if (z === 6 && x === 3 && y === 1) {
            cells.push([x, y, z, 4]);
          } else if (z === 6 && x === 3 && y === 2) {
            cells.push([x, y, z, 5]);
          } else if (x === 6 && (z === 2 || z === 3) && (y === 2 || y === 3)) {
            cells.push([x, y, z, 3]);
          } else {
            cells.push([x, y, z, 1]);
          }
        }
      }
    }
  }

  const analysis = analyzeStructure({
    from: [0, 0, 0],
    to: [6, 5, 6],
    blockTable,
    cells,
  });

  assert.deepEqual(analysis.dimensions, [7, 6, 7]);
  assert.equal(analysis.floors.length, 2);
  assert.equal(analysis.floors[0].y, 0);
  assert.equal(analysis.floors[0].role, "floor");
  assert.equal(analysis.floors[0].clearanceAbove, 4);
  assert.equal(analysis.floors[1].y, 5);
  assert.equal(analysis.floors[1].role, "roof");

  const south = analysis.facades.find((f) => f.side === "south")!;
  assert.equal(south.openings.length, 1);
  assert.equal(south.openings[0].kind, "door");
  assert.deepEqual(south.openings[0].from, [3, 1, 6]);
  assert.deepEqual(south.openings[0].to, [3, 2, 6]);

  const east = analysis.facades.find((f) => f.side === "east")!;
  assert.equal(east.openings.length, 1);
  assert.equal(east.openings[0].kind, "window");
  assert.equal(east.openings[0].width, 2);
  assert.equal(east.openings[0].height, 2);

  assert.equal(analysis.materials.floor[0].block, "minecraft:cobblestone");
  assert.equal(analysis.materials.wall[0].block, "minecraft:stone_bricks");
  assert.equal(analysis.materials.roof[0].block, "minecraft:oak_planks");
  assert.ok(analysis.materials.openings.some((m) => m.block === "minecraft:glass_pane"));

  const text = formatStructureAnalysis(analysis);
  assert.ok(text.includes("Structure bbox [0,0,0]..[6,5,6]"));
  assert.ok(text.includes("door[3,1,6..3,2,6]"));
  assert.ok(text.includes("window[6,2,2..6,3,3]"));
});
