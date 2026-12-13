import test from "node:test";
import assert from "node:assert/strict";
import {
  CAMERA_SENSITIVITY_KEY,
  DEFAULT_CAMERA_SENSITIVITY,
  clampSensitivity,
  computeActiveZoneMargin,
  remapCameraResult,
  remapPointerArray,
  readStoredCameraSensitivity,
  writeStoredCameraSensitivity,
} from "../js/camera-mapping.js";

test("clampSensitivity and computeActiveZoneMargin respect [1.0, 2.0] bounds", () => {
  assert.equal(clampSensitivity("bad"), DEFAULT_CAMERA_SENSITIVITY);
  assert.equal(clampSensitivity(0.2), 1.0);
  assert.equal(clampSensitivity(3.5), 2.0);
  assert.equal(computeActiveZoneMargin(1.0), 0);
  assert.ok(Math.abs(computeActiveZoneMargin(1.35) - (0.5 * (1 - 1 / 1.35))) < 1e-6);
  assert.equal(computeActiveZoneMargin(2.0), 0.25);
});

test("remapPointerArray preserves center and maps near-edge camera coords to all 4 web edges", () => {
  assert.deepEqual(remapPointerArray([0.5, 0.5, 0.1], 1.35), [0.5, 0.5, 0.1]);
  assert.deepEqual(remapPointerArray([0.12, 0.12, 0], 1.35), [0, 0, 0]);
  assert.deepEqual(remapPointerArray([0.88, 0.88, 0], 1.35), [1, 1, 0]);
  assert.equal(remapPointerArray(null, 1.35), null);
});

test("remapCameraResult preserves raw_pointer for preview while remapping pointers, positions, and drag deltas", () => {
  const input = {
    gesture: "PINCH",
    pointer: [0.12, 0.88, -0.02],
    primary_pointer: [0.12, 0.88, 0],
    secondary_pointer: [0.88, 0.12, 0],
    events: [
      { action: "GRAB", position: { x: 0.12, y: 0.88, z: -0.02 } },
      { action: "MOVE", dx: 10, dy: -20, position: { x: 0.5, y: 0.5, z: 0 } },
    ],
  };

  const out = remapCameraResult(input, 1.5);
  assert.deepEqual(out.raw_pointer, [0.12, 0.88, -0.02]);
  assert.deepEqual(out.pointer, [0, 1, -0.02]);
  assert.deepEqual(out.primary_pointer, [0, 1, 0]);
  assert.deepEqual(out.secondary_pointer, [1, 0, 0]);
  assert.deepEqual(out.events[0].position, { x: 0, y: 1, z: -0.02 });
  assert.equal(out.events[1].dx, 15);
  assert.equal(out.events[1].dy, -30);
});

test("read/writeStoredCameraSensitivity persist clamped values safely", () => {
  const store = new Map();
  const storage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
  };

  assert.equal(readStoredCameraSensitivity(storage), DEFAULT_CAMERA_SENSITIVITY);
  const written = writeStoredCameraSensitivity(storage, 1.65);
  assert.equal(written, 1.65);
  assert.equal(store.get(CAMERA_SENSITIVITY_KEY), "1.65");
  assert.equal(readStoredCameraSensitivity(storage), 1.65);

  store.set(CAMERA_SENSITIVITY_KEY, "9.9");
  assert.equal(readStoredCameraSensitivity(storage), 2.0);
});
