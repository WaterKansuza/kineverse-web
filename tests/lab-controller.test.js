import test from "node:test";
import assert from "node:assert/strict";
import { LabController } from "../js/lab-controller.js";

function createFakeSceneHost() {
  return {
    kind: "fake",
    capabilities: { partsTray: true, progressiveReload: false, fullscreen: true },
    sources: [],
    pointers: [],
    commands: [],
    tools: [],
    resets: 0,
    placed: [],
    trayConsumeNext: false,
    setControlSource(src) { this.sources.push(src); },
    sendPointer(x, y) { this.pointers.push([x, y]); },
    sendCommand(ev) { this.commands.push(ev); },
    setToolMode(mode) { this.tools.push(mode); },
    reset() { this.resets += 1; },
    placePart(idx) { this.placed.push(idx); },
    cancelTransientInput() {},
    handleCameraTray(_res, ptr) {
      if (this.trayConsumeNext) return { consumed: true, progress: 0.5, point: { x: 10, y: 20 }, pointer: ptr };
      return { consumed: false, pointer: ptr };
    },
  };
}

test("LabController arbitrates camera/glove forwarding while VoiceSession is busy", () => {
  const host = createFakeSceneHost();
  let stopped = 0;
  const ctrl = new LabController({
    sceneHost: host,
    cameraCtrl: { stop() { stopped += 1; } },
  });

  ctrl.setSource("camera");
  ctrl.setVoiceBusy(true);
  const blocked = ctrl.handleCameraResult({
    gesture: "PINCH",
    raw: "PINCH",
    pointer: [0.4, 0.5],
    elapsedUs: 120,
    events: [{ action: "GRAB" }],
  });
  assert.equal(blocked.forwarded, false);
  assert.equal(host.commands.length, 0);
  assert.equal(host.pointers.length, 0);

  ctrl.setVoiceBusy(false);
  const passed = ctrl.handleCameraResult({
    gesture: "PINCH",
    raw: "PINCH",
    pointer: [0.4, 0.5],
    elapsedUs: 180,
    events: [{ action: "GRAB" }],
  });
  assert.equal(passed.forwarded, true);
  assert.equal(host.pointers.length, 1);
  assert.equal(host.commands.length, 1);

  // Switching off camera releases pinch and stops camera
  ctrl.setSource("mouse");
  assert.equal(stopped, 1);
  assert.equal(host.commands.at(-1).action, "RELEASE");
});

test("LabController suppresses non-safety camera events while dwelling on Parts UI", () => {
  const host = createFakeSceneHost();
  const ctrl = new LabController({ sceneHost: host });
  ctrl.setSource("camera");

  ctrl.handleCameraResult(
    {
      gesture: "PINCH",
      raw: "PINCH",
      pointer: [0.2, 0.2],
      events: [{ action: "GRAB" }, { action: "RELEASE" }],
    },
    { checkDwell: () => true }
  );

  assert.equal(host.pointers.length, 0);
  assert.deepEqual(host.commands.map((c) => c.action), ["RELEASE"]);
});

test("LabController skips forwarding glove events when voice is busy or source != glove", () => {
  const host = createFakeSceneHost();
  const ctrl = new LabController({ sceneHost: host });
  assert.equal(ctrl.handleGloveEvent({ action: "GRAB" }), false);

  ctrl.setSource("glove");
  ctrl.setVoiceBusy(true);
  assert.equal(ctrl.handleGloveEvent({ action: "GRAB" }), false);

  ctrl.setVoiceBusy(false);
  assert.equal(ctrl.handleGloveEvent({ action: "GRAB" }), true);
  assert.equal(host.commands.length, 1);
});

test("LabController builds accurate experiment telemetry summary", () => {
  const host = createFakeSceneHost();
  const ctrl = new LabController({ sceneHost: host });
  ctrl.setSource("camera");
  ctrl.handleCameraResult({ gesture: "OPEN_PALM", elapsedUs: 100, events: [] });
  ctrl.handleCameraResult({ gesture: "OPEN_PALM", elapsedUs: 200, events: [] });
  ctrl.updateProgress({ snapped: 5, total: 8 });

  const payload = ctrl.buildTelemetryPayload({ engine: "rust-wasm", nowIso: "2026-12-07T00:00:00.000Z" });
  assert.deepEqual(payload, {
    source: "camera",
    engine: "rust-wasm",
    completedSteps: 5,
    totalSteps: 8,
    meanComputeUs: 150,
    exportedAt: "2026-12-07T00:00:00.000Z",
  });
});
