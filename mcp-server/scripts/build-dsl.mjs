#!/usr/bin/env node
// Builds the sandbox DSL runtime: concatenates the src/capabilities/build/dsl
// fragments (in file order — the fragments share one IIFE scope, exactly like
// the original single string did) into vendor/dsl.iife.js, which sandboxCore.ts
// evaluates inside the vm context. Keep fragment names prefixed with their order.
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(import.meta.url), "..", "..");
const dslDir = join(root, "src", "capabilities", "build", "dsl");
const outDir = join(root, "vendor");
mkdirSync(outDir, { recursive: true });

const fragments = readdirSync(dslDir)
  .filter((name) => name.endsWith(".js"))
  .sort((a, b) => (parseInt(a, 10) || 0) - (parseInt(b, 10) || 0) || a.localeCompare(b));

let source = "(function () {\n  'use strict';\n\n";
for (const name of fragments) {
  source += readFileSync(join(dslDir, name), "utf8");
}
source += "})();\n";

writeFileSync(join(outDir, "dsl.iife.js"), source);
console.log(`dsl: bundled ${fragments.length} fragments -> vendor/dsl.iife.js (${source.length} bytes)`);
