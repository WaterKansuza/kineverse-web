import test from "node:test";
import assert from "node:assert/strict";
import {
  smoothDamp1D,
  SpringCursor2D,
  LandmarkSkeletonSmoother,
} from "../js/motion-smoother.js";

test("smoothDamp1D converges smoothly without overshoot", () => {
  let value = 0;
  let velocity = 0;
  for (let i = 0; i < 30; i++) {
    const step = smoothDamp1D(value, 1, velocity, 0.045, 1 / 60);
    value = step.value;
    velocity = step.velocity;
    assert.ok(value <= 1.0001, `overshoot detected: ${value}`);
  }
  assert.ok(value > 0.98, `did not converge fast enough: ${value}`);
});

test("SpringCursor2D interpolates smoothly at 60 FPS between 30 FPS camera samples", () => {
  const spring = new SpringCursor2D({ smoothTime: 0.042 });
  spring.setTarget(0.2, 0.5, 0, 0, 0);
  assert.deepEqual(spring.step(0), [0.2, 0.5]);

  spring.setTarget(0.3, 0.5, 1.5, 0, 0.033);
  const s1 = spring.step(0.033 + 0.016);
  const s2 = spring.step(0.033 + 0.032);
  assert.ok(s1[0] > 0.2 && s1[0] < s2[0] && s2[0] <= 0.35);

  spring.reset();
  assert.equal(spring.step(0.1), null);
});

test("LandmarkSkeletonSmoother reduces stationary 21-landmark jitter while tracking fast moves", () => {
  const smoother = new LandmarkSkeletonSmoother({ smoothTime: 0.038 });
  const samples = [];

  for (let f = 0; f < 45; f++) {
    const t = f * 0.033;
    const jx = (f % 2 === 0 ? 1 : -1) * 0.005;
    const jy = (f % 3 === 0 ? 1 : -1) * 0.005;
    const hand = Array.from({ length: 21 }, (_, idx) => [0.5 + idx * 0.002 + jx, 0.5 + jy, 0]);
    smoother.updateTargets([hand], t);
    const outA = smoother.sample(t + 0.016);
    if (f >= 15 && outA) {
      samples.push(outA[0][8][0]);
    }
  }

  const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
  const rms = Math.sqrt(samples.reduce((a, b) => a + (b - mean) ** 2, 0) / samples.length);
  // Raw jitter RMS was 0.005 -> smoother should cut it by >70%
  assert.ok(rms < 0.0015, `Skeleton smoother RMS too high: ${rms}`);

  // Fast move check
  const shifted = Array.from({ length: 21 }, (_, idx) => [0.75 + idx * 0.002, 0.5, 0]);
  for (let i = 0; i < 4; i++) {
    const t = 1.6 + i * 0.033;
    smoother.updateTargets([shifted], t);
    smoother.sample(t + 0.016);
  }
  const fastOut = smoother.sample(1.75);
  assert.ok(fastOut[0][8][0] > 0.65, `Skeleton lagged too much on fast move: ${fastOut[0][8][0]}`);
});
