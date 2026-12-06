import assert from "node:assert/strict";
import test from "node:test";
import { runBuildScriptInline } from "../src/capabilities/build/sandboxCore.js";
import type { Palette } from "../src/core/domain.js";
import type { PlayerState } from "../src/core/protocol.js";

const PLAYER: PlayerState = {
  inWorld: true,
  x: 0,
  y: 64,
  z: 0,
  dimension: "minecraft:overworld",
  creative: true,
  opLevel: 4,
  strategy: "direct",
};

const PALETTE: Palette = {
  mc: "1.21.4",
  hash: "test",
  blocks: [
    { id: "minecraft:stone_bricks", hex: "#7a7a7a", category: "stone", tags: [], full: true },
    { id: "minecraft:oak_planks", hex: "#a2824e", category: "planks", tags: [], full: true },
    { id: "minecraft:spruce_planks", hex: "#6f4e2a", category: "planks", tags: [], full: true },
    { id: "minecraft:glass", hex: "#cceeff", category: "glass", tags: [], full: true },
  ],
  allBlocks: [
    "minecraft:air",
    "minecraft:stone_bricks",
    "minecraft:oak_planks",
    "minecraft:spruce_planks",
    "minecraft:glass",
  ],
};

test("modular sandbox shares frozen params, prelude, b.mark Vec anchors, and tracks parts & overwrites", () => {
  const result = runBuildScriptInline("", {
    player: PLAYER,
    palette: PALETTE,
    anchor: [10, 64, 20],
    params: { width: 5, wallMat: "stone_bricks", roofMat: "spruce_planks" },
    prelude: `
      function corner() { return b.origin(); }
    `,
    modules: [
      {
        name: "shell",
        code: `
          const o = corner();
          b.box(o, o.add(params.width - 1, 2, 0), params.wallMat);
          b.mark("roof_base", o.above(3));
          b.mark("meta_info", { width: params.width });
          // Verify params is frozen
          let frozen = false;
          try { (function() { "use strict"; params.width = 99; })(); } catch (e) { frozen = true; }
          b.mark("params_frozen", frozen && Object.isFrozen(params) && params.width === 5);
        `,
      },
      {
        name: "roof",
        code: `
          const rb = b.mark("roof_base");
          b.box(rb, rb.add(params.width - 1, 0, 0), params.roofMat);
          b.part("chimney", () => {
            b.set(rb.above(1), "stone_bricks");
          });
          // Intentionally overwrite one shell block to verify partOverwrites tracking
          b.set(rb.below(1), "glass");
        `,
      },
    ],
  });

  assert.equal(result.error, undefined);
  assert.deepEqual(result.marks?.roof_base, [10, 67, 20]);
  assert.deepEqual(result.marks?.meta_info, { width: 5 });
  assert.equal(result.marks?.params_frozen, true);

  assert.ok(result.parts?.shell);
  assert.ok(result.parts?.roof);
  assert.ok(result.parts?.["roof/chimney"]);
  assert.equal(result.parts.shell.blocks, 14); // 15 - 1 overwritten by roof
  assert.equal(result.parts.roof.blocks, 6); // 5 roof + 1 glass overwrite
  assert.equal(result.parts["roof/chimney"].blocks, 1);
  assert.equal(result.partOverwrites?.["roof->shell"], 1);
  // Clean ops must not leak internal _part fields
  assert.equal("_part" in result.ops[0], false);
  assert.ok(result.opPartMap);
  assert.equal(result.opPartMap.indices.length, result.ops.length);
});

test("modular sandbox reports accurate module filename and line number on error", () => {
  const result = runBuildScriptInline("", {
    player: PLAYER,
    palette: PALETTE,
    anchor: [0, 64, 0],
    modules: [
      { name: "foundation", code: `b.set(b.origin(), "stone_bricks");` },
      { name: "roof", code: `const x = 1;\nconst y = 2;\nthrow new Error("bad roof pitch");` },
    ],
  });

  assert.match(result.error ?? "", /bad roof pitch/);
  assert.match(result.errorLocation ?? "", /^module:roof\.js:3:/);
});
