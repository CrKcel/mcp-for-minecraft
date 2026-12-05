import test from "node:test";
import assert from "node:assert/strict";
import { solveStates } from "../src/capabilities/build/stateSolver.js";
import type { Op, Palette, PaletteEntry, WorldSample } from "../src/core/domain.js";

const bool = ["true", "false"];
const dirs = ["north", "east", "south", "west"];
const wallSide = ["none", "low", "tall"];
const stairShapes = ["straight", "inner_left", "inner_right", "outer_left", "outer_right"];

const palette: Palette = {
  mc: "test",
  hash: "test",
  blocks: [
    {
      id: "minecraft:oak_fence",
      hex: "#aa8855",
      category: "wood",
      tags: [],
      full: false,
      props: { north: bool, east: bool, south: bool, west: bool, waterlogged: bool },
    },
    {
      id: "minecraft:cobblestone_wall",
      hex: "#888888",
      category: "stone",
      tags: [],
      full: false,
      props: { north: wallSide, east: wallSide, south: wallSide, west: wallSide, up: bool, waterlogged: bool },
    },
    {
      id: "minecraft:oak_stairs",
      hex: "#aa8855",
      category: "wood",
      tags: [],
      full: false,
      props: { facing: dirs, half: ["top", "bottom"], shape: stairShapes, waterlogged: bool },
    },
    {
      id: "minecraft:stone",
      hex: "#777777",
      category: "stone",
      tags: [],
      full: true,
    },
  ] as PaletteEntry[],
  allBlocks: ["minecraft:oak_fence", "minecraft:cobblestone_wall", "minecraft:oak_stairs", "minecraft:stone", "minecraft:air"],
};

test("repairBoundary updates neighboring existing fence and stair states outside edited region", () => {
  const world: WorldSample = {
    blocks: {
      from: [0, 0, 0],
      to: [4, 2, 4],
      blockTable: [
        "minecraft:oak_fence[east=false,north=false,south=false,west=false]",
        "minecraft:oak_stairs[facing=north,half=bottom,shape=straight]",
      ],
      cells: [
        [0, 0, 0, 0], // fence at (0,0,0) - we will place a stone block at (1,0,0)
        [3, 0, 0, 1], // stair facing north at (3,0,0) - we will place stair facing east at (3,0,-1)
      ],
    },
  };

  const ops: Op[] = [
    { x: 1, y: 0, z: 0, block: "minecraft:stone" },
    { x: 3, y: 0, z: -1, block: "minecraft:oak_stairs[facing=east,half=bottom]" },
  ];

  const stats = solveStates(ops, { palette, world, autoState: true, repairBoundary: true });
  assert.equal(stats.boundaryRepaired, 2);

  const repairedFence = ops.find((o) => o.x === 0 && o.y === 0 && o.z === 0);
  assert.ok(repairedFence);
  assert.equal(repairedFence.block, "minecraft:oak_fence[east=true,north=false,south=false,west=false]");

  const repairedStair = ops.find((o) => o.x === 3 && o.y === 0 && o.z === 0);
  assert.ok(repairedStair);
  assert.equal(repairedStair.block, "minecraft:oak_stairs[facing=north,half=bottom,shape=outer_right]");
});

test("repairBoundary does nothing when disabled", () => {
  const world: WorldSample = {
    blocks: {
      from: [0, 0, 0],
      to: [2, 1, 2],
      blockTable: ["minecraft:oak_fence[east=false,north=false,south=false,west=false]"],
      cells: [[0, 0, 0, 0]],
    },
  };
  const ops: Op[] = [{ x: 1, y: 0, z: 0, block: "minecraft:stone" }];
  const stats = solveStates(ops, { palette, world, autoState: true, repairBoundary: false });
  assert.equal(stats.boundaryRepaired, undefined);
  assert.equal(ops.length, 1);
});
