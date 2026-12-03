import test from "node:test";
import assert from "node:assert/strict";
import { formatState, parseStateSpec } from "../src/capabilities/build/blockSpec.js";
import { runBuildScriptInline } from "../src/capabilities/build/sandbox.js";

/**
 * Parity between the host-side block-spec parser (blockSpec.ts) and the
 * in-sandbox DSL copy: every spec the DSL emits must parse and canonically
 * reformat through the host parser, and the DSL's namespace prefixing must
 * match the host's base-id extraction.
 */

const allBlocks = [
  "minecraft:stone",
  "minecraft:oak_stairs",
  "minecraft:oak_fence",
  "minecraft:glass_pane",
  "minecraft:stone_brick_wall",
];

const schemas: Record<string, Record<string, string[]>> = {
  "minecraft:oak_stairs": {
    facing: ["north", "east", "south", "west"],
    half: ["top", "bottom"],
    shape: ["straight", "inner_left", "inner_right", "outer_left", "outer_right"],
  },
  "minecraft:stone_brick_wall": {
    north: ["none", "low", "tall"],
    east: ["none", "low", "tall"],
    south: ["none", "low", "tall"],
    west: ["none", "low", "tall"],
  },
};

const palette = {
  mc: "test",
  hash: "test",
  propsVersion: 1,
  blocks: allBlocks.map((id) => ({
    id,
    hex: "#777777",
    category: "other",
    tags: [],
    ...(schemas[id] ? { props: schemas[id] } : {}),
  })),
  allBlocks,
};

const player = {
  x: 0,
  y: 64,
  z: 0,
  eyeY: 66,
  yaw: 0,
  pitch: 0,
  dimension: "minecraft:overworld",
  creative: true,
  opLevel: 2,
  strategy: "direct",
  reach: 5,
  inWorld: true,
};

function run(script: string) {
  return runBuildScriptInline(script, { player, palette, anchor: [0, 0, 0], timeoutMs: 5000, maxOps: 200000 });
}

test("host parser round-trips canonical specs", () => {
  const specs = [
    "minecraft:stone",
    "minecraft:oak_stairs[facing=east,half=top]",
    "minecraft:stone_brick_wall[north=low,west=tall]",
  ];
  for (const spec of specs) {
    const parsed = parseStateSpec(spec);
    assert.ok(parsed);
    assert.equal(formatState(parsed.base, parsed.props), spec);
  }
});

test("host parser rejects malformed state parts", () => {
  assert.equal(parseStateSpec("minecraft:stone[facing=north"), null);
  assert.equal(parseStateSpec(""), null);
  const parsed = parseStateSpec("minecraft:stone[=junk,facing=north]");
  assert.ok(parsed);
  assert.deepEqual(parsed.props, { facing: "north" });
});

test("sandbox DSL emits specs the host parser accepts and canonicalizes", () => {
  const result = run(`
    b.set([0, 0, 0], "stone");
    b.set([1, 0, 0], "oak_stairs[facing=east,half=top]");
    b.set([2, 0, 0], "minecraft:stone_brick_wall[north=low,west=tall]");
  `);
  assert.ok(!result.error, result.error);
  const specs = result.ops.map((op) => op.block);
  assert.equal(specs[0], "minecraft:stone");
  for (const spec of specs) {
    const parsed = parseStateSpec(spec);
    assert.ok(parsed, `host parser failed on DSL output ${spec}`);
    assert.ok(parsed.base.startsWith("minecraft:"), `DSL output lost the namespace: ${spec}`);
    assert.equal(formatState(parsed.base, parsed.props), spec, `host reformat diverged for ${spec}`);
  }
  // explicit properties survive; derived ones (shape/connections) may be added
  // by autoState — the host parser must accept the enriched output as-is.
  assert.match(specs[1], /facing=east/);
  assert.match(specs[1], /half=top/);
  assert.match(specs[2], /north=low/);
  assert.match(specs[2], /west=tall/);
});
