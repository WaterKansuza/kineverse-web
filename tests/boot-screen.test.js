import test from "node:test";
import assert from "node:assert/strict";
import { BOOT_TIPS, BootProgressModel } from "../js/boot-screen.js";

test("BootProgressModel initializes at 0% with wasm active and remaining stages pending", () => {
  const m = new BootProgressModel();
  const s = m.snapshot();
  assert.equal(s.percent, 0);
  assert.equal(s.drawFraction, 0);
  assert.equal(s.isCompiling, false);
  assert.deepEqual(s.stages, { wasm: "active", download: "pending", compile: "pending" });
  assert.equal(s.tip.id, BOOT_TIPS[0].id);
});

test("BootProgressModel advances monotonically through WASM, download 0..90%, compile creep 90..98%, and 100%", () => {
  const m = new BootProgressModel();

  m.markWasmReady("rust-wasm");
  let s = m.snapshot();
  assert.equal(s.percent, 12);
  assert.deepEqual(s.stages, { wasm: "done", download: "active", compile: "pending" });

  m.setUnityProgress(0.45, 1000);
  const mid = m.snapshot().percent;
  assert.ok(mid > 45 && mid < 55);

  // Out-of-order lower progress must never decrease percent
  m.setUnityProgress(0.1, 1200);
  assert.equal(m.snapshot().percent, mid);

  // Reaches 90% and starts compiling
  m.setUnityProgress(0.9, 2000);
  s = m.snapshot();
  assert.equal(s.percent, 90);
  assert.equal(s.isCompiling, true);
  assert.deepEqual(s.stages, { wasm: "done", download: "done", compile: "active" });

  // Creep approaches 98% asymptotically without reaching 99%
  m.tickCompile(5500);
  const creep1 = m.snapshot().percent;
  assert.ok(creep1 > 90 && creep1 <= 98);
  m.tickCompile(60000);
  const creep2 = m.snapshot().percent;
  assert.ok(creep2 >= creep1 && creep2 <= 98);

  // Complete snaps cleanly to 100%
  m.markComplete();
  s = m.snapshot();
  assert.equal(s.percent, 100);
  assert.equal(s.drawFraction, 1);
  assert.equal(s.isCompiling, false);
  assert.deepEqual(s.stages, { wasm: "done", download: "done", compile: "done" });
});

test("BootProgressModel handles Three.js fallback and tip carousel wrapping", () => {
  const m = new BootProgressModel();
  m.markWasmReady("js-fallback");
  m.markFallback();
  const s = m.snapshot();
  assert.match(s.statusText, /Three\.js/);
  assert.equal(s.stages.download, "done");
  assert.equal(s.stages.compile, "active");

  assert.equal(m.prevTip().id, BOOT_TIPS.at(-1).id);
  assert.equal(m.nextTip().id, BOOT_TIPS[0].id);
  assert.equal(m.selectTip(2).id, BOOT_TIPS[2].id);
});
