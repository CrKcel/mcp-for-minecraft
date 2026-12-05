import test from "node:test";
import assert from "node:assert/strict";
import { computeFraming, computeInsideFraming, nextInsideCorner } from "../src/capabilities/build/framing.js";

const room = { minX: 0, minY: 64, minZ: 0, maxX: 9, maxY: 69, maxZ: 7 };

test("inside framing places the camera at eye height inside the room", () => {
  const framing = computeInsideFraming(room, { corner: "nw", eyeHeight: 1.6, lookHeight: 1.2 });
  assert.equal(framing.view, "inside");
  assert.equal(framing.corner, "nw");
  assert.ok(framing.pos[0] >= 1 && framing.pos[0] <= 9);
  assert.ok(framing.pos[2] >= 1 && framing.pos[2] <= 7);
  assert.equal(framing.pos[1], 66.6);
  assert.ok(Number.isFinite(framing.yaw));
  assert.ok(framing.pitch > 0, "camera should look slightly down at the room");
  assert.equal(framing.distance > 0, true);
});

test("inside framing uses the requested far corner", () => {
  const framing = computeInsideFraming(room, { corner: "se" });
  assert.equal(framing.corner, "se");
  assert.ok(framing.pos[0] > 5, "se corner is on the east side");
  assert.ok(framing.pos[2] > 4, "se corner is on the south side");
});

test("inside framing auto-selects the corner nearest the player", () => {
  const framing = computeInsideFraming(room, { corner: "auto", player: [8, 65, 6] });
  assert.equal(framing.corner, "se");
});

test("inside framing stays inside tiny bounds", () => {
  const tiny = { minX: 5, minY: 64, minZ: 5, maxX: 5, maxY: 66, maxZ: 5 };
  const framing = computeInsideFraming(tiny);
  assert.ok(framing.pos[0] >= 5.5 && framing.pos[0] <= 6.5);
  assert.ok(framing.pos[2] >= 5.5 && framing.pos[2] <= 6.5);
  assert.ok(framing.pos[1] > 64 && framing.pos[1] < 66);
});

test("inside corner cycling covers all four corners", () => {
  assert.equal(nextInsideCorner("nw"), "ne");
  assert.equal(nextInsideCorner("ne"), "se");
  assert.equal(nextInsideCorner("se"), "sw");
  assert.equal(nextInsideCorner("sw"), "nw");
});

test("exterior framing still returns the expected side", () => {
  const framing = computeFraming(room, "south", 1.15, 70, 16 / 9);
  assert.equal(framing.view, "south");
  assert.ok(framing.pos[2] > room.maxZ);
});

test("exterior framing clamps the camera to the render distance", () => {
  const large = { minX: 0, minY: 64, minZ: 0, maxX: 99, maxY: 163, maxZ: 99 };
  const near = computeFraming(large, "iso", 1.15, 70, 16 / 9, 20);
  assert.equal(near.clamped, true);
  assert.ok(near.distance <= 20);
  const dx = near.pos[0] - near.center[0];
  const dz = near.pos[2] - near.center[2];
  assert.ok(Math.sqrt(dx * dx + dz * dz) <= 20.01);
  const far = computeFraming(large, "iso", 1.15, 70, 16 / 9, 1000);
  assert.equal(far.clamped, false);
});
