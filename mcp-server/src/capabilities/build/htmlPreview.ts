import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseHex } from "./color.js";
import { baseBlockId, isAirBlock } from "./blockSpec.js";
import { previewBlockBoxes } from "./preview/geometry.js";
import type { Bounds, Op, Palette } from "../../core/domain.js";

let threeSource: string | null | undefined;
const previewDirs: string[] = [];
let exitHookInstalled = false;

function installExitHook(): void {
  if (exitHookInstalled) {
    return;
  }
  exitHookInstalled = true;
  process.once("exit", () => {
    for (const dir of previewDirs) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // best effort: never block process exit on temp cleanup
      }
    }
  });
}

function getThreeSource(): string | null {
  if (threeSource !== undefined) {
    return threeSource;
  }
  try {
    threeSource = readFileSync(new URL("../../../vendor/three-viewer.iife.js", import.meta.url), "utf8");
  } catch {
    threeSource = null;
  }
  return threeSource;
}

export interface HtmlPreviewOptions {
  focus?: Bounds;
  contextOps?: Op[];
  dimContext?: boolean;
}

export interface HtmlPreviewResult {
  path: string;
  bytes: number;
  blocks: number;
  boxes: number;
  contextBlocks: number;
}

function dimHex(hex: string, amount = 0.62): string {
  try {
    const rgb = parseHex(hex);
    const bg = parseHex("#151a21");
    const mix = (a: number, b: number) => Math.round((a * (1 - amount) + b * amount) * 255);
    return `#${[mix(rgb.r, bg.r), mix(rgb.g, bg.g), mix(rgb.b, bg.b)]
      .map((value) => value.toString(16).padStart(2, "0"))
      .join("")}`;
  } catch {
    return hex;
  }
}

/**
 * Writes a self-contained three.js viewer for humans. Block models use the
 * same sub-block geometry as the PNG preview, so stairs, slabs, trapdoors and
 * fences render with their real proportions.
 */
export function writeHtmlPreview(
  ops: Op[],
  palette: Palette,
  options: HtmlPreviewOptions = {},
): HtmlPreviewResult | null {
  const three = getThreeSource();
  if (!three) {
    return null;
  }
  const colors = new Map<string, string>();
  for (const entry of palette.blocks) {
    colors.set(entry.id, entry.hex);
  }
  const focus = options.focus;
  const inFocus = (x: number, y: number, z: number): boolean =>
    !focus ||
    (x >= focus.minX && x <= focus.maxX && y >= focus.minY && y <= focus.maxY && z >= focus.minZ && z <= focus.maxZ);

  const visible = ops.filter((op) => !isAirBlock(op.block) && inFocus(op.x, op.y, op.z));
  const buildKeys = new Set(ops.map((op) => `${op.x},${op.y},${op.z}`));
  const context = (options.contextOps ?? []).filter(
    (op) => !isAirBlock(op.block) && inFocus(op.x, op.y, op.z) && !buildKeys.has(`${op.x},${op.y},${op.z}`),
  );
  const contextDim = options.dimContext === false ? 0.35 : 0.62;
  const boxes: Array<[number, number, number, number, number, number, string]> = [];
  for (const op of context) {
    const color = dimHex(colors.get(baseBlockId(op.block)) ?? "#969491", contextDim);
    for (const box of previewBlockBoxes(op.block)) {
      boxes.push([
        op.x + box.x0,
        op.y + box.y0,
        op.z + box.z0,
        op.x + box.x1,
        op.y + box.y1,
        op.z + box.z1,
        color,
      ]);
    }
  }
  for (const op of visible) {
    const color = colors.get(baseBlockId(op.block)) ?? "#969491";
    for (const box of previewBlockBoxes(op.block)) {
      boxes.push([
        op.x + box.x0,
        op.y + box.y0,
        op.z + box.z0,
        op.x + box.x1,
        op.y + box.y1,
        op.z + box.z1,
        color,
      ]);
    }
  }
  // `boxes` embed palette hex strings from the mod; escape closing script tags
  // so a malformed color value cannot break out of the inline script context.
  const source = JSON.stringify(boxes).replace(/<\/script/gi, "<\\/script");
  const viewerScript = `(function () {
  "use strict";
  var BOXES = ${source};
  if (!BOXES.length) {
    document.getElementById("info").textContent = "No non-air blocks";
    return;
  }
  var renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  document.body.appendChild(renderer.domElement);

  var scene = new THREE.Scene();
  scene.background = new THREE.Color(0x151a21);
  var camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 5000);
  scene.add(new THREE.AmbientLight(0xffffff, 1.15));
  var sun = new THREE.DirectionalLight(0xffffff, 1.8);
  sun.position.set(1, 2, 1.5);
  scene.add(sun);
  var fill = new THREE.DirectionalLight(0x9bb8ff, 0.55);
  fill.position.set(-1, 0.5, -1);
  scene.add(fill);

  var minX = Infinity, minY = Infinity, minZ = Infinity;
  var maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  var i;
  for (i = 0; i < BOXES.length; i++) {
    var b = BOXES[i];
    if (b[0] < minX) minX = b[0];
    if (b[1] < minY) minY = b[1];
    if (b[2] < minZ) minZ = b[2];
    if (b[3] > maxX) maxX = b[3];
    if (b[4] > maxY) maxY = b[4];
    if (b[5] > maxZ) maxZ = b[5];
  }
  var target = new THREE.Vector3((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2);
  var diagonal = Math.sqrt(
    Math.pow(maxX - minX, 2) + Math.pow(maxY - minY, 2) + Math.pow(maxZ - minZ, 2)
  );
  function fitRadius() {
    var halfV = camera.fov * Math.PI / 360;
    var halfH = Math.atan(Math.tan(halfV) * camera.aspect);
    var half = Math.min(halfV, halfH);
    return Math.max(8, (diagonal / 2) / Math.max(0.05, Math.sin(half)) * 1.05);
  }
  var radius = fitRadius();
  var theta = Math.PI * 0.25;
  var phi = Math.PI * 0.32;
  var geometry = new THREE.BoxGeometry(1, 1, 1);
  var material = new THREE.MeshLambertMaterial({ color: 0xffffff });
  var mesh = new THREE.InstancedMesh(geometry, material, BOXES.length);
  var matrix = new THREE.Matrix4();
  var color = new THREE.Color();
  for (i = 0; i < BOXES.length; i++) {
    var box = BOXES[i];
    var sx = box[3] - box[0];
    var sy = box[4] - box[1];
    var sz = box[5] - box[2];
    matrix.makeScale(sx, sy, sz);
    matrix.setPosition((box[0] + box[3]) / 2, (box[1] + box[4]) / 2, (box[2] + box[5]) / 2);
    mesh.setMatrixAt(i, matrix);
    mesh.setColorAt(i, color.set(box[6]));
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  scene.add(mesh);

  function update() {
    var sinPhi = Math.sin(phi);
    camera.position.set(
      target.x + radius * sinPhi * Math.sin(theta),
      target.y + radius * Math.cos(phi),
      target.z + radius * sinPhi * Math.cos(theta)
    );
    camera.lookAt(target);
    renderer.render(scene, camera);
  }
  var dragging = false;
  var lastX = 0, lastY = 0;
  renderer.domElement.addEventListener("pointerdown", function (event) {
    dragging = true;
    lastX = event.clientX;
    lastY = event.clientY;
    renderer.domElement.setPointerCapture(event.pointerId);
  });
  renderer.domElement.addEventListener("pointermove", function (event) {
    if (!dragging) return;
    theta -= (event.clientX - lastX) * 0.008;
    phi -= (event.clientY - lastY) * 0.008;
    phi = Math.max(0.08, Math.min(Math.PI - 0.08, phi));
    lastX = event.clientX;
    lastY = event.clientY;
    update();
  });
  renderer.domElement.addEventListener("pointerup", function () {
    dragging = false;
  });
  renderer.domElement.addEventListener("wheel", function (event) {
    event.preventDefault();
    radius = Math.max(2, Math.min(radius * Math.exp(event.deltaY * 0.001), Math.max(50, diagonal * 8)));
    update();
  }, { passive: false });
  window.addEventListener("resize", function () {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    update();
  });
  update();
})();`;
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Minecraft build preview</title>
<style>
  html,body{margin:0;height:100%;overflow:hidden;background:#151a21;color:#c9d1d9;font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace}
  canvas{display:block;width:100%;height:100%}
  #info{position:fixed;left:12px;top:10px;padding:6px 10px;background:#10151bcc;border:1px solid #2a3440;border-radius:6px;pointer-events:none}
  #hint{position:fixed;right:12px;bottom:10px;opacity:.65}
</style>
</head>
<body>
<div id="info">${visible.length} blocks · ${boxes.length} boxes${context.length ? ` · ${context.length} context` : ""} · drag to orbit · wheel to zoom</div>
<div id="hint">MCP for Minecraft · three.js</div>
<script>${three.replace(/<\/script/gi, "<\\/script")}</script>
<script>${viewerScript}</script>
</body>
</html>`;
  installExitHook();
  const dir = mkdtempSync(join(tmpdir(), "mcp-minecraft-preview-"));
  previewDirs.push(dir);
  const path = join(dir, "preview.html");
  writeFileSync(path, html, "utf8");
  return {
    path,
    bytes: Buffer.byteLength(html),
    blocks: visible.length,
    boxes: boxes.length,
    contextBlocks: context.length,
  };
}
