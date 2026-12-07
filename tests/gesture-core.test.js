import test from "node:test";
import assert from "node:assert/strict";
import { OneEuro3D, JsFallbackPipeline, createGestureCore } from "../js/gesture-core.js";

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

test("JsFallbackPipeline uses pinch midpoint for GRAB/RELEASE and exempts CANCEL from cooldown", () => {
  const fb = new JsFallbackPipeline();
  const pinch = makeSyntheticLandmarks(0.5, 0.55, "PINCH");
  const expectedMidX = (pinch[12] + pinch[24]) * 0.5;
  const expectedMidY = (pinch[13] + pinch[25]) * 0.5;

  let grabRes;
  for (let i = 0; i < 4; i++) {
    grabRes = fb.process(pinch, 4 / 3, "right", 0.98, 0.1 + i * 0.033);
  }
  const grabEv = grabRes.events.find((e) => e.action === "GRAB");
  assert.ok(grabEv);
  assert.ok(Math.abs(grabEv.position.x - expectedMidX) < 1e-6);
  assert.ok(Math.abs(grabEv.position.y - expectedMidY) < 1e-6);

  // Immediate FIST transition after PINCH releases with midpoint and fires CANCEL without cooldown block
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
