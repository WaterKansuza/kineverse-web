import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { OneEuro3D, JsFallbackPipeline, createGestureCore } from "../js/gesture-core.js";
import { initSync, WasmHandPipeline } from "../pkg/kineverse_core.js";

const wasmBytes = fs.readFileSync(new URL("../pkg/kineverse_core_bg.wasm", import.meta.url));
initSync({ module: wasmBytes });

function makeSyntheticLandmarks(cx, cy, pose) {
  const lm = Array.from({ length: 21 }, () => [cx, cy, 0]);
  lm[0] = [cx, cy + 0.22, 0];
  lm[5] = [cx - 0.08, cy - 0.04, 0];
  lm[9] = [cx, cy - 0.06, 0];
  lm[13] = [cx + 0.07, cy - 0.03, 0];
  lm[17] = [cx + 0.13, cy + 0.02, 0];

  const ext = {
    OPEN_PALM: [1, 1, 1, 1],
    POINTING: [1, 0, 0, 0],
    TWO_FINGERS: [1, 1, 0, 0],
    FIST: [0, 0, 0, 0],
    PINCH: [0.6, 1, 1, 1],
  }[pose];

  const tips = [8, 12, 16, 20];
  const mcps = [5, 9, 13, 17];
  tips.forEach((t, idx) => {
    const mx = lm[mcps[idx]][0];
    const my = lm[mcps[idx]][1];
    const len = ext[idx] ? 0.24 : 0.03;
    lm[t] = [mx, my - len, 0];
    lm[t - 1] = [mx, my - len * 0.65, 0];
    lm[t - 2] = [mx, my - len * 0.35, 0];
  });

  if (pose === "PINCH") {
    lm[4] = [cx - 0.04, cy - 0.24, 0];
    lm[8] = [cx - 0.035, cy - 0.235, 0];
  } else if (pose === "FIST") {
    lm[4] = [cx - 0.03, cy - 0.03, 0];
  } else {
    lm[4] = [cx - 0.17, cy - 0.02, 0];
  }
  const flat = new Float32Array(63);
  for (let i = 0; i < 21; i++) {
    flat[i * 3] = lm[i][0];
    flat[i * 3 + 1] = lm[i][1];
    flat[i * 3 + 2] = lm[i][2];
  }
  return flat;
}

test("OneEuro3D smooths jitter without lag explosion and resets cleanly", () => {
  const f = new OneEuro3D(0.85, 1.5, 1.0);
  const p0 = f.filter({ x: 0.5, y: 0.5, z: 0 }, 0.0);
  assert.deepEqual(p0, { x: 0.5, y: 0.5, z: 0 });
  const p1 = f.filter({ x: 0.52, y: 0.5, z: 0 }, 0.033);
  assert.ok(p1.x > 0.5 && p1.x < 0.52);
  f.reset();
  const p2 = f.filter({ x: 0.9, y: 0.1, z: 0 }, 1.0);
  assert.deepEqual(p2, { x: 0.9, y: 0.1, z: 0 });
});

test("JsFallbackPipeline uses unified knuckle/palm anchor (zero pinch-dip jump) and exempts CANCEL from cooldown", () => {
  const fb = new JsFallbackPipeline();
  fb.setSensitivity(1.0);
  const open = makeSyntheticLandmarks(0.5, 0.55, "OPEN_PALM");
  const pinch = makeSyntheticLandmarks(0.5, 0.55, "PINCH");
  const expectedAnchorX = 0.5 * pinch[15] + 0.25 * pinch[27] + 0.25 * pinch[0];
  const expectedAnchorY = 0.5 * pinch[16] + 0.25 * pinch[28] + 0.25 * pinch[1];

  const openRes = fb.process(open, 4 / 3, "right", 0.98, 0.05);
  let grabRes;
  for (let i = 0; i < 4; i++) {
    grabRes = fb.process(pinch, 4 / 3, "right", 0.98, 0.1 + i * 0.033);
  }
  const grabEv = grabRes.events.find((e) => e.action === "GRAB");
  assert.ok(grabEv);
  assert.ok(Math.abs(grabEv.position.x - expectedAnchorX) < 1e-4);
  assert.ok(Math.abs(grabEv.position.y - expectedAnchorY) < 1e-4);
  assert.ok(Math.hypot(grabRes.pointer[0] - openRes.pointer[0], grabRes.pointer[1] - openRes.pointer[1]) < 1e-4);

  // Immediate FIST transition after PINCH releases with retroactive anchor and fires CANCEL without cooldown block
  const fist = makeSyntheticLandmarks(0.5, 0.55, "FIST");
  let fistRes;
  for (let i = 0; i < 8; i++) {
    fistRes = fb.process(fist, 4 / 3, "right", 0.98, 0.3 + i * 0.033);
  }
  assert.deepEqual(fistRes.events.map((e) => e.action), ["RELEASE", "CANCEL"]);
});

test("createGestureCore falls back cleanly when WASM fails to load", async () => {
  const core = await createGestureCore({
    loadWasm: async () => {
      throw new Error("no wasm in test");
    },
    onFallback: () => {},
  });
  assert.equal(core.backend, "js-fallback");
  const res = core.process(makeSyntheticLandmarks(0.5, 0.5, "OPEN_PALM"), 4 / 3, "right", 0.95, 0.1);
  assert.equal(res.backend, "js-fallback");
  assert.ok(Array.isArray(res.pointer));
});

function makeAnatomicalLandmarks(cx, cy, pose) {
  const flat = new Float32Array(63);
  const set = (i, x, y, z = 0) => {
    flat[i * 3] = x;
    flat[i * 3 + 1] = y;
    flat[i * 3 + 2] = z;
  };
  set(0, cx, cy + 0.22);
  set(1, cx - 0.04, cy + 0.14);
  set(2, cx - 0.07, cy + 0.06);
  set(3, cx - 0.11, cy + 0.01);
  set(5, cx - 0.08, cy - 0.04);
  set(9, cx, cy - 0.06);
  set(13, cx + 0.07, cy - 0.03);
  set(17, cx + 0.13, cy + 0.02);

  const ext = {
    OPEN_PALM: [1, 1, 1, 1],
    FIST: [0, 0, 0, 0],
    PINCH: [0.6, 1, 1, 1],
    CURLED: [0, 0, 0, 0],
  }[pose];
  const mcps = [5, 9, 13, 17];
  const tips = [8, 12, 16, 20];
  tips.forEach((t, i) => {
    const mx = flat[mcps[i] * 3];
    const my = flat[mcps[i] * 3 + 1];
    if (pose === "CURLED") {
      set(t - 2, mx, my - 0.14, 0);
      set(t - 1, mx, my - 0.09, -0.06);
      set(t, mx, my - 0.04, -0.09);
    } else if (ext[i] > 0.5) {
      set(t - 2, mx, my - 0.09);
      set(t - 1, mx, my - 0.17);
      set(t, mx, my - 0.24);
    } else {
      set(t - 2, mx, my - 0.04, -0.02);
      set(t - 1, mx, my + 0.02, -0.05);
      set(t, mx, my + 0.06, -0.04);
    }
  });
  if (pose === "PINCH") {
    set(3, cx - 0.06, cy - 0.12);
    set(4, cx - 0.04, cy - 0.21);
    set(6, cx - 0.06, cy - 0.11);
    set(7, cx - 0.045, cy - 0.165);
    set(8, cx - 0.035, cy - 0.205);
  } else if (pose === "FIST") {
    set(4, cx - 0.03, cy - 0.03, -0.02);
  } else {
    set(4, cx - 0.17, cy - 0.02);
  }
  return flat;
}

test("3D joint alignment rejects curled fingers from OPEN_PALM in both WASM and JS fallback", () => {
  const curled = makeAnatomicalLandmarks(0.5, 0.52, "CURLED");
  const wasm = new WasmHandPipeline();
  const js = new JsFallbackPipeline();

  const wRes = JSON.parse(wasm.process_landmarks(curled, 4 / 3, "right", 0.98, 0.05));
  const jRes = js.process(curled, 4 / 3, "right", 0.98, 0.05);
  assert.notEqual(wRes.raw, "OPEN_PALM");
  assert.notEqual(jRes.raw, "OPEN_PALM");
});

test("FIST->PINCH 340ms grace period blocks accidental GRAB in both WASM and JS fallback", () => {
  const fist = makeAnatomicalLandmarks(0.5, 0.52, "FIST");
  const pinch = makeAnatomicalLandmarks(0.5, 0.52, "PINCH");

  for (const [name, create, step] of [
    ["rust-wasm", () => new WasmHandPipeline(), (p, lm, t) => JSON.parse(p.process_landmarks(lm, 4 / 3, "right", 0.98, t))],
    ["js-fallback", () => new JsFallbackPipeline(), (p, lm, t) => p.process(lm, 4 / 3, "right", 0.98, t)],
  ]) {
    const p = create();
    for (let i = 0; i < 6; i++) step(p, fist, i * 0.033);
    for (let i = 6; i < 12; i++) {
      const res = step(p, pinch, i * 0.033);
      assert.equal(res.events.some((e) => e.action === "GRAB"), false, `${name} should block early GRAB`);
    }
    let grabbedAfter = false;
    for (let i = 0; i < 6; i++) {
      const res = step(p, pinch, 0.65 + i * 0.033);
      if (res.events.some((e) => e.action === "GRAB")) grabbedAfter = true;
    }
    assert.equal(grabbedAfter, true, `${name} should allow GRAB after grace period`);
  }
});

test("Two-hand axis lock separates TWO_HAND_ZOOM and TWO_HAND_ROTATE in both WASM and JS fallback", () => {
  for (const [name, create, stepTwo] of [
    [
      "rust-wasm",
      () => new WasmHandPipeline(),
      (p, h1, h2, t) => JSON.parse(p.process_two_hands(h1, "right", 0.98, h2, "left", 0.98, 4 / 3, t)),
    ],
    [
      "js-fallback",
      () => new JsFallbackPipeline(),
      (p, h1, h2, t) => p.processTwoHands(h1, "right", 0.98, h2, "left", 0.98, 4 / 3, t),
    ],
  ]) {
    const p = create();
    let lastZoom;
    for (let i = 0; i < 14; i++) {
      const sp = 0.1 + i * 0.02;
      lastZoom = stepTwo(
        p,
        makeAnatomicalLandmarks(0.5 + sp, 0.52, "PINCH"),
        makeAnatomicalLandmarks(0.5 - sp, 0.52, "PINCH"),
        i * 0.033
      );
    }
    assert.equal(lastZoom.gesture, "TWO_HAND_ZOOM", `${name} zoom gesture`);
    assert.equal(lastZoom.axis_lock, "ZOOM", `${name} zoom axis lock`);
    assert.equal(lastZoom.events.some((e) => e.action === "SCALE" && e.delta > 0), true, `${name} SCALE event`);
    assert.equal(lastZoom.events.some((e) => e.action === "ROTATE"), false, `${name} suppress ROTATE`);

    p.reset();
    let lastRot;
    for (let i = 0; i < 14; i++) {
      const a = i * 0.08;
      const r = 0.2;
      lastRot = stepTwo(
        p,
        makeAnatomicalLandmarks(0.5 + r * Math.cos(a), 0.5 + r * Math.sin(a), "PINCH"),
        makeAnatomicalLandmarks(0.5 - r * Math.cos(a), 0.5 - r * Math.sin(a), "PINCH"),
        i * 0.033
      );
    }
    assert.equal(lastRot.gesture, "TWO_HAND_ROTATE", `${name} rotate gesture`);
    assert.equal(lastRot.axis_lock, "ROTATE", `${name} rotate axis lock`);
    assert.equal(lastRot.events.some((e) => e.action === "ROTATE" && Math.abs(e.delta) > 0), true, `${name} ROTATE event`);
    assert.equal(lastRot.events.some((e) => e.action === "SCALE"), false, `${name} suppress SCALE`);
  }
});

test("createGestureCore falls back seamlessly if stale WASM throws missing process_two_hands", async () => {
  class StaleWasmPipeline {
    process_landmarks() {
      return JSON.stringify({ gesture: "OPEN_PALM", raw: "OPEN_PALM", confidence: 0.9, state: "ACTIVE", pointer: [0.5, 0.5, 0], events: [] });
    }
    process_two_hands() {
      throw new TypeError("wasm.wasmhandpipeline_process_two_hands is not a function");
    }
    on_hand_lost() {
      return JSON.stringify({ gesture: "NO_HAND", raw: "NO_HAND", confidence: 0, state: "NO_HAND", pointer: null, events: [] });
    }
    reset() {}
  }

  const core = await createGestureCore({
    loadWasm: async () => ({ WasmHandPipeline: StaleWasmPipeline }),
  });

  const h1 = makeAnatomicalLandmarks(0.65, 0.52, "PINCH");
  const h2 = makeAnatomicalLandmarks(0.35, 0.52, "PINCH");
  const res = core.processTwoHands(h1, "right", 0.98, h2, "left", 0.98, 4 / 3, 0.1);
  assert.equal(res.backend, "js-fallback");
  assert.equal(res.two_hand, false);
  assert.ok(Array.isArray(res.pointer));
});

test("OneEuro3D isolates XY smoothing from noisy Z fluctuations", () => {
  const f = new OneEuro3D(0.65, 7.0, 1.2);
  const xs = [];
  for (let i = 0; i < 40; i++) {
    const zNoise = i % 2 === 0 ? 0.12 : -0.12;
    const xNoise = i % 2 === 0 ? 0.003 : -0.003;
    const out = f.filter({ x: 0.5 + xNoise, y: 0.5, z: zNoise }, i * 0.033);
    if (i >= 10) xs.push(out.x);
  }
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const rms = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length);
  assert.ok(rms < 0.0008, `XY RMS contaminated by Z: ${rms}`);
});

test("Stationary hand with webcam jitter stays under 0.001 RMS and rejects 1-frame spikes in both WASM and JS fallback", () => {
  const base = makeAnatomicalLandmarks(0.5, 0.52, "OPEN_PALM");
  for (const [name, create, step] of [
    ["rust-wasm", () => new WasmHandPipeline(), (p, lm, t) => JSON.parse(p.process_landmarks(lm, 4 / 3, "right", 0.98, t))],
    ["js-fallback", () => new JsFallbackPipeline(), (p, lm, t) => p.process(lm, 4 / 3, "right", 0.98, t)],
  ]) {
    const p = create();
    const xs = [];
    for (let i = 0; i < 50; i++) {
      const lm = new Float32Array(base);
      const jx = Math.sin(i * 1.7) * 0.0035;
      const jy = Math.cos(i * 2.3) * 0.0035;
      const jz = Math.sin(i * 3.1) * 0.05;
      for (let k = 0; k < 21; k++) {
        lm[k * 3] += jx;
        lm[k * 3 + 1] += jy;
        lm[k * 3 + 2] += jz;
      }
      const res = step(p, lm, i * 0.033);
      if (i >= 15) xs.push(res.pointer[0]);
    }
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
    const rms = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length);
    assert.ok(rms < 0.001, `${name} stationary RMS too high: ${rms}`);

    // Inject 1-frame spike > 0.25 -> must be rejected without jumping
    const spike = makeAnatomicalLandmarks(0.85, 0.52, "OPEN_PALM");
    const spikeRes = step(p, spike, 50 * 0.033);
    assert.ok(spikeRes.outliers_rejected >= 1, `${name} should reject spike`);
    assert.ok(Math.abs(spikeRes.pointer[0] - mean) < 0.05, `${name} should hold near steady anchor on 1-frame spike`);
  }
});
