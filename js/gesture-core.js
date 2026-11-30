/**
 * Rust WASM Gesture Core Loader.
 * Nạp kineverse_core.wasm (wasm-bindgen) để tính toán 21 landmarks -> cử chỉ & OneEuro3D.
 * Có bản dự phòng 1:1 bằng JS nếu trình duyệt không nạp được WASM.
 */

const STATIC_TO_ACTION = {
  OPEN_PALM: "ACTIVATE",
  PINCH: "GRAB",
  FIST: "CANCEL",
  POINTING: "SELECT",
  TWO_FINGERS: "SWITCH_MODE",
};

class JsFallbackPipeline {
  constructor() {
    this.state = "NO_HAND";
    this.current = "UNKNOWN";
    this.cand = "UNKNOWN";
    this.candN = 0;
    this.active = false;
    this.lost = 0;
    this.grabFired = false;
    this.lastFire = {};
    this.anchor = null;
    this.lastMoveT = -1e9;
    this.xPrev = null;
  }

  reset() {
    this.state = "NO_HAND";
    this.current = "UNKNOWN";
    this.cand = "UNKNOWN";
    this.candN = 0;
    this.active = false;
    this.lost = 0;
    this.grabFired = false;
    this.lastFire = {};
    this.anchor = null;
    this.xPrev = null;
  }

  process(flat, aspect, hand, hscore, tSec) {
    if (!flat || flat.length < 63) return this.onHandLost(tSec);

    const p = [];
    for (let i = 0; i < 21; i++) {
      p.push([flat[i * 3] * aspect, flat[i * 3 + 1], flat[i * 3 + 2] * aspect]);
    }
    const dist = (a, b) => Math.hypot(p[a][0] - p[b][0], p[a][1] - p[b][1], p[a][2] - p[b][2]);
    const handSize = Math.max((dist(0, 5) + dist(0, 9) + dist(0, 13)) / 3, 1e-6);

    const tips = [8, 12, 16, 20];
    const mcps = [5, 9, 13, 17];
    const ext = tips.map((tip, i) => {
      const r = dist(tip, 0) / Math.max(dist(mcps[i], 0), 1e-6);
      return Math.max(0, Math.min(1, (r - 1.25) / 0.45));
    });

    const pinchRatio = dist(4, 8) / handSize;
    const center = [0, 5, 9, 13, 17].reduce(
      (acc, idx) => [acc[0] + p[idx][0] / 5, acc[1] + p[idx][1] / 5, acc[2] + p[idx][2] / 5],
      [0, 0, 0]
    );
    const mid = [(p[4][0] + p[8][0]) / 2, (p[4][1] + p[8][1]) / 2, (p[4][2] + p[8][2]) / 2];
    const reach = Math.hypot(mid[0] - center[0], mid[1] - center[1], mid[2] - center[2]) / handSize;
    const idxOut = dist(8, 5) / handSize;
    const shape =
      0.5 * Math.max(0, Math.min(1, (idxOut - 0.45) / 0.22)) +
      0.5 * Math.max(0, Math.min(1, (reach - 0.68) / 0.18));

    const thr = this.current === "PINCH" ? 0.5 : 0.36;
    const shapeMin = this.current === "PINCH" ? 0.25 : 0.5;
    let label = "UNKNOWN";
    let conf = 0;

    if (pinchRatio < thr && shape >= shapeMin) {
      label = "PINCH";
      conf = Math.min(1, 0.65 + 0.2 * Math.max(0, Math.min(1, 1 - pinchRatio / 0.36)) + 0.15 * shape);
    } else {
      const up = ext.map((e) => e > 0.5);
      const margin = (want) => Math.min(...ext.map((e, i) => (want[i] ? e : 1 - e)));
      if (up.every(Boolean)) {
        label = "OPEN_PALM";
        conf = margin([1, 1, 1, 1]);
      } else if (up.every((u) => !u)) {
        label = "FIST";
        conf = margin([0, 0, 0, 0]);
      } else if (up[0] && !up[1] && !up[2] && !up[3]) {
        label = "POINTING";
        conf = margin([1, 0, 0, 0]);
      } else if (up[0] && up[1] && !up[2] && !up[3]) {
        label = "TWO_FINGERS";
        conf = margin([1, 1, 0, 0]);
      }
    }

    if (this.state === "NO_HAND") this.state = this.active ? "ACTIVE" : "IDLE";
    this.lost = 0;
    if (conf < 0.6) label = "UNKNOWN";
    if (label === this.cand) this.candN += 1;
    else {
      this.cand = label;
      this.candN = 1;
    }

    const need = this.current === "PINCH" && label !== "PINCH" ? (label === "FIST" ? 8 : 5) : 4;
    const events = [];
    if (this.candN >= need && label !== this.current) {
      const prev = this.current;
      this.current = label;
      if (prev === "PINCH") {
        this.grabFired = false;
        events.push({ action: "RELEASE", gesture: "PINCH", confidence: conf, hand, position: { x: flat[12], y: flat[13], z: flat[14] } });
      }
      const act = STATIC_TO_ACTION[label];
      if (act) {
        const last = this.lastFire[act];
        const cd = act === "GRAB" ? 0.3 : 0.6;
        if (last === undefined || tSec - last >= cd) {
          this.lastFire[act] = tSec;
          const ptIdx = act === "SELECT" ? 8 : act === "GRAB" ? 4 : 9;
          events.push({
            action: act,
            gesture: label,
            confidence: conf,
            hand,
            position: { x: flat[ptIdx * 3], y: flat[ptIdx * 3 + 1], z: flat[ptIdx * 3 + 2] },
          });
          if (act === "GRAB") this.grabFired = true;
          if (act === "ACTIVATE") this.active = true;
          if (act === "CANCEL") this.active = false;
        }
      }
      this.state = this.current === "PINCH" ? "GRABBING" : this.active ? "ACTIVE" : "IDLE";
    }

    const pinchRaw = {
      x: (flat[12] + flat[24]) * 0.5,
      y: (flat[13] + flat[25]) * 0.5,
      z: (flat[14] + flat[26]) * 0.5,
    };
    const rawPtr =
      this.current === "PINCH"
        ? pinchRaw
        : { x: flat[24], y: flat[25], z: flat[26] };
    const cur = this.xPrev
      ? {
          x: 0.28 * rawPtr.x + 0.72 * this.xPrev.x,
          y: 0.28 * rawPtr.y + 0.72 * this.xPrev.y,
          z: 0.28 * rawPtr.z + 0.72 * this.xPrev.z,
        }
      : rawPtr;
    this.xPrev = cur;

    if (this.current === "PINCH" && this.grabFired && label === "PINCH") {
      if (!this.anchor || events.length > 0) {
        this.anchor = { ...cur };
        this.lastMoveT = tSec;
      } else if (tSec - this.lastMoveT >= 0.05) {
        const dx = cur.x - this.anchor.x;
        const dy = cur.y - this.anchor.y;
        if (Math.hypot(dx, dy) >= 0.004) {
          this.anchor = { ...cur };
          this.lastMoveT = tSec;
          events.push({
            action: "MOVE",
            gesture: "PINCH_DRAG",
            confidence: 0.95,
            hand,
            dx: +(dx * 640).toFixed(2),
            dy: +(dy * 480).toFixed(2),
            position: cur,
          });
        }
      }
    } else {
      this.anchor = null;
    }

    const ptr = [cur.x, cur.y, cur.z];
    return { gesture: this.current, raw: label, confidence: conf, state: this.state, pointer: ptr, events };
  }

  onHandLost(tSec) {
    if (this.state === "NO_HAND") return { gesture: "NO_HAND", raw: "NO_HAND", confidence: 0, state: "NO_HAND", pointer: null, events: [] };
    this.lost += 1;
    if (this.lost < 8) {
      const ptr = this.xPrev ? [this.xPrev.x, this.xPrev.y, this.xPrev.z] : null;
      return { gesture: this.current, raw: "NO_HAND", confidence: 0, state: this.state, pointer: ptr, events: [] };
    }
    const events = [];
    if (this.current === "PINCH") events.push({ action: "RELEASE", gesture: "TRACKING_LOST", confidence: 1, reason: "tracking_lost" });
    this.grabFired = false;
    this.state = "NO_HAND";
    this.current = "UNKNOWN";
    this.cand = "UNKNOWN";
    this.candN = 0;
    this.anchor = null;
    this.xPrev = null;
    return { gesture: "NO_HAND", raw: "NO_HAND", confidence: 0, state: "NO_HAND", tracking_lost: true, pointer: null, events };
  }
}

export async function createGestureCore() {
  try {
    const wasmMod = await import("../pkg/kineverse_core.js");
    await wasmMod.default();
    const pipeline = new wasmMod.WasmHandPipeline();
    return {
      backend: "rust-wasm",
      process(flatArray, aspect, hand, score, tSec) {
        const t0 = performance.now();
        const json = pipeline.process_landmarks(flatArray, aspect, hand || "right", score, tSec);
        const elapsedUs = (performance.now() - t0) * 1000;
        const parsed = JSON.parse(json);
        return { backend: "rust-wasm", elapsedUs, ...parsed };
      },
      onHandLost(tSec) {
        const t0 = performance.now();
        const json = pipeline.on_hand_lost(tSec);
        const elapsedUs = (performance.now() - t0) * 1000;
        return { backend: "rust-wasm", elapsedUs, ...JSON.parse(json) };
      },
      reset() {
        pipeline.reset();
      },
    };
  } catch (err) {
    console.warn("[Kineverse] Không nạp được Rust WASM, chuyển sang JS Fallback:", err);
    const fb = new JsFallbackPipeline();
    return {
      backend: "js-fallback",
      process(flatArray, aspect, hand, score, tSec) {
        const t0 = performance.now();
        const res = fb.process(flatArray, aspect, hand, score, tSec);
        return { backend: "js-fallback", elapsedUs: (performance.now() - t0) * 1000, ...res };
      },
      onHandLost(tSec) {
        const t0 = performance.now();
        const res = fb.onHandLost(tSec);
        return { backend: "js-fallback", elapsedUs: (performance.now() - t0) * 1000, ...res };
      },
      reset() {
        fb.reset();
      },
    };
  }
}
