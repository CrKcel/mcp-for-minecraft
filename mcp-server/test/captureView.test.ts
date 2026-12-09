import test from "node:test";
import assert from "node:assert/strict";
import type { ModClient } from "../src/core/modClient.js";
import type { PlayerState, ScreenshotOptions, ScreenshotResult } from "../src/core/protocol.js";
import { captureToolDefinitions } from "../src/capabilities/perception/captureTool.js";

function makeTool(player: Partial<PlayerState>, resultOverride: Partial<ScreenshotResult> = {}) {
  const calls: ScreenshotOptions[] = [];
  const fullPlayer: PlayerState = {
    inWorld: true,
    singleplayer: true,
    creative: false,
    spectator: false,
    gameMode: "survival",
    x: 10,
    y: 64,
    z: -4,
    eyeY: 65.62,
    yaw: 90,
    pitch: -15,
    fov: 70,
    renderDistance: 12,
    ...player,
  };
  const mod = {
    compatibilityError: null,
    async ensureConnected() {},
    async getPlayerState() {
      return fullPlayer;
    },
    async screenshot(options: ScreenshotOptions): Promise<ScreenshotResult> {
      calls.push(options);
      return {
        source: options.source ?? "offscreen",
        pngBase64: "AAAA",
        originalWidth: 1280,
        originalHeight: 720,
        width: options.maxWidth && options.maxWidth > 0 ? options.maxWidth : 1280,
        height: options.maxWidth && options.maxWidth > 0 ? 360 : 720,
        scale: options.maxWidth && options.maxWidth > 0 ? options.maxWidth / 1280 : 1,
        fov: options.fov ?? 70,
        maxWidth: options.maxWidth ?? 0,
        settleTicks: options.source === "player" ? 0 : (options.settleTicks ?? 4),
        framesRendered: options.source === "player" ? 0 : 4,
        allSectionsRendered: true,
        camera: {
          chunkLoaded: true,
          inSolid: false,
          inFluid: false,
        },
        cameraWarnings: [],
        ...resultOverride,
      };
    },
  } as unknown as ModClient;

  const tool = captureToolDefinitions(mod).find((t) => t.name === "capture_view")!;
  return { tool, calls };
}

test("capture_view uses offscreen freecam in creative mode", async () => {
  const { tool, calls } = makeTool({ gameMode: "creative", creative: true });
  const result = await tool.handler({
    mode: "camera",
    pos: [1, 70, 2],
    lookAt: [5, 65, 5],
    width: 800,
    height: 600,
  });
  assert.equal(result.isError, undefined);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].source, "offscreen");
  assert.deepEqual(calls[0].pos, [1, 70, 2]);
  assert.equal(calls[0].width, 800);
  const meta = JSON.parse(result.content[1].text);
  assert.equal(meta.source, "offscreen");
  assert.equal(meta.mode, "camera");
});

test("capture_view uses offscreen freecam in spectator mode", async () => {
  const { tool, calls } = makeTool({ gameMode: "spectator", spectator: true });
  const result = await tool.handler({
    mode: "framing",
    bbox: [
      [0, 64, 0],
      [10, 72, 10],
    ],
    view: "iso",
  });
  assert.equal(result.isError, undefined);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].source, "offscreen");
  const meta = JSON.parse(result.content[1].text);
  assert.equal(meta.source, "offscreen");
  assert.equal(meta.mode, "framing");
});

test("capture_view uses player viewport in survival mode and forwards maxWidth", async () => {
  const { tool, calls } = makeTool({ gameMode: "survival", creative: false, spectator: false });
  const result = await tool.handler({ maxWidth: 640 });
  assert.equal(result.isError, undefined);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { source: "player", maxWidth: 640 });
  assert.equal(result.content[0].type, "image");
  const meta = JSON.parse(result.content[1].text);
  assert.equal(meta.source, "player");
  assert.equal(meta.mode, "player");
  assert.equal(meta.view, "player");
  assert.deepEqual(meta.position, [10, 65.62, -4]);
  assert.equal(meta.yaw, 90);
  assert.equal(meta.pitch, -15);
  assert.equal(meta.width, 640);
});

test("capture_view rejects offscreen/freecam parameters in survival and adventure modes", async () => {
  for (const gameMode of ["survival", "adventure"] as const) {
    const { tool, calls } = makeTool({ gameMode, creative: false, spectator: false });
    const badPos = await tool.handler({ pos: [0, 70, 0] });
    assert.equal(badPos.isError, true);
    assert.match(badPos.content[0].text, /player viewport only/i);

    const badFraming = await tool.handler({
      mode: "framing",
      bbox: [
        [0, 64, 0],
        [4, 68, 4],
      ],
    });
    assert.equal(badFraming.isError, true);

    const badSize = await tool.handler({ width: 1280, height: 720 });
    assert.equal(badSize.isError, true);

    assert.equal(calls.length, 0);
  }
});
