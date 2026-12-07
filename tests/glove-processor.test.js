import test from "node:test";
import assert from "node:assert/strict";
import { GloveProcessor, classifyGlovePattern } from "../js/glove-processor.js";

const RAW_OPEN = [900, 900, 900, 900, 900];
const RAW_PINCH = [2900, 2900, 900, 900, 900];
const RAW_FIST = [2900, 2900, 2900, 2900, 2900];
const NO_IMU = [0, 0, 1, 0, 0, 0];

test("classifyGlovePattern recognizes canonical 5-finger postures", () => {
  assert.equal(classifyGlovePattern([false, false, false, false, false], [0.1, 0.1, 0.1, 0.1, 0.1]).label, "OPEN_PALM");
  assert.equal(classifyGlovePattern([true, true, false, false, false], [0.9, 0.9, 0.1, 0.1, 0.1]).label, "PINCH");
  assert.equal(classifyGlovePattern([false, true, true, true, true], [0.1, 0.9, 0.9, 0.9, 0.9]).label, "FIST");
});

test("GloveProcessor debounces single-frame spikes and emits on stableFrames", () => {
  const gp = new GloveProcessor({ stableFrames: 3 });

  const r1 = gp.processSample(RAW_OPEN, NO_IMU, 100);
  assert.equal(r1.events.length, 0);
  const r2 = gp.processSample(RAW_OPEN, NO_IMU, 140);
  assert.equal(r2.events.length, 0);
  const r3 = gp.processSample(RAW_OPEN, NO_IMU, 180);
  assert.deepEqual(r3.events.map((e) => e.action), ["ACTIVATE"]);

  // Single-frame noise glitch does not fire FIST
  const glitch = gp.processSample(RAW_FIST, NO_IMU, 220);
  assert.equal(glitch.events.length, 0);
  assert.equal(glitch.state.gesture, "OPEN_PALM");
});

test("GloveProcessor suppresses zero-delta MOVE spam while pinching and emits MOVE only past deadzone", () => {
  const gp = new GloveProcessor({ stableFrames: 2, moveIntervalMs: 50, moveDeadzone: 0.004 });
  gp.processSample(RAW_PINCH, NO_IMU, 100);
  gp.processSample(RAW_PINCH, NO_IMU, 140);
  const grab = gp.processSample(RAW_PINCH, NO_IMU, 180);
  assert.deepEqual(grab.events.map((e) => e.action), ["GRAB"]);

  // Holding still for 200ms emits zero MOVE events
  for (let t = 220; t <= 420; t += 40) {
    const idle = gp.processSample(RAW_PINCH, NO_IMU, t);
    assert.equal(idle.events.length, 0);
  }

  // Moving pointer past deadzone after moveIntervalMs emits MOVE with real dx/dy
  gp.setPointer(0.55, 0.52, 0.2);
  const moved = gp.processSample(RAW_PINCH, NO_IMU, 470);
  assert.equal(moved.events.length, 1);
  assert.equal(moved.events[0].action, "MOVE");
  assert.ok(Math.abs(moved.events[0].dx) > 0);
});

test("GloveProcessor exempts RELEASE and CANCEL from cooldowns", () => {
  const gp = new GloveProcessor({ stableFrames: 1, cooldownMs: { default: 5000, GRAB: 5000 } });
  // Settle EMA into PINCH first
  gp.processSample(RAW_PINCH, NO_IMU, 100);
  const grabRes = gp.processSample(RAW_PINCH, NO_IMU, 120);
  assert.deepEqual(grabRes.events.map((e) => e.action), ["GRAB"]);

  // Transition immediately into FIST -> EMA crosses bendHi on 2nd sample
  gp.processSample(RAW_FIST, NO_IMU, 130);
  const res = gp.processSample(RAW_FIST, NO_IMU, 140);
  assert.deepEqual(res.events.map((e) => e.action), ["RELEASE", "CANCEL"]);
});

test("GloveProcessor supports 2-axis IMU swipe with cooldown throttling", () => {
  const gp = new GloveProcessor({ stableFrames: 1, imuThreshold: 180, imuCooldownMs: 700 });
  const first = gp.processSample(RAW_OPEN, [0, 0, 1, 0, 0, 220], 1000);
  assert.ok(first.events.some((e) => e.action === "MOVE_RIGHT"));

  // Throttled 100ms later
  const throttled = gp.processSample(RAW_OPEN, [0, 0, 1, 0, 0, -220], 1100);
  assert.equal(throttled.events.some((e) => e.action === "MOVE_LEFT"), false);

  // Allowed after cooldown with gy UP swipe
  const up = gp.processSample(RAW_OPEN, [0, 0, 1, 0, 210, 0], 1750);
  assert.ok(up.events.some((e) => e.action === "MOVE_UP"));
});

test("GloveProcessor calibrates lo/hi ranges deterministically using injected clock", () => {
  const gp = new GloveProcessor({ minCalSamples: 5, minCalSpan: 200 });
  gp.startCalibration(1000, 500);
  for (let i = 0; i < 6; i++) {
    const val = 500 + i * 500;
    const res = gp.processSample([val, val, val, val, val], NO_IMU, 1000 + i * 100);
    if (i < 5) assert.equal(res.calibrationFinished, undefined);
    else assert.equal(res.calibrationFinished?.ok, true);
  }
  assert.deepEqual(gp.lo, [500, 500, 500, 500, 500]);
  assert.deepEqual(gp.hi, [3000, 3000, 3000, 3000, 3000]);
});
