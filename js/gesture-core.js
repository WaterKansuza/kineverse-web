/**
 * Rust WASM Gesture Core Loader.
 * Nạp kineverse_core.wasm (wasm-bindgen) để tính toán 21 landmarks -> cử chỉ & OneEuro3D.
 * Có bản dự phòng 1:1 bằng JS (OneEuro3D + pinch midpoint) nếu trình duyệt không nạp được WASM.
 */

const STATIC_TO_ACTION = Object.freeze({
  OPEN_PALM: "ACTIVATE",
  PINCH: "GRAB",
  FIST: "CANCEL",
  POINTING: "SELECT",
  TWO_FINGERS: "SWITCH_MODE",
});

const NO_COOLDOWN_ACTIONS = new Set(["RELEASE", "CANCEL", "RESET"]);

export class OneEuro3D {
  constructor(minCutoff = 0.85, beta = 1.5, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.xPrev = null;
    this.dxPrev = { x: 0, y: 0, z: 0 };
    this.tPrev = 0;
  }

  reset() {
    this.xPrev = null;
    this.dxPrev = { x: 0, y: 0, z: 0 };
    this.tPrev = 0;
  }

  static _alpha(cutoff, dt) {
    const safeDt = Math.max(dt, 1e-4);
    const tau = 1.0 / (2.0 * Math.PI * cutoff);
    return 1.0 / (1.0 + tau / safeDt);
  }

  filter(val, tSec) {
    if (!this.xPrev) {
      this.xPrev = { x: val.x, y: val.y, z: val.z };
      this.dxPrev = { x: 0, y: 0, z: 0 };
      this.tPrev = tSec;
      return { ...this.xPrev };
    }

    const dt = Math.max(tSec - this.tPrev, 1e-4);
    const aD = OneEuro3D._alpha(this.dCutoff, dt);
    const dxRaw = {
      x: (val.x - this.xPrev.x) / dt,
      y: (val.y - this.xPrev.y) / dt,
      z: (val.z - this.xPrev.z) / dt,
    };

    const dxFiltered = {
      x: aD * dxRaw.x + (1.0 - aD) * this.dxPrev.x,
      y: aD * dxRaw.y + (1.0 - aD) * this.dxPrev.y,
      z: aD * dxRaw.z + (1.0 - aD) * this.dxPrev.z,
    };
    this.dxPrev = dxFiltered;

    const speed = Math.hypot(dxFiltered.x, dxFiltered.y, dxFiltered.z);
    const cutoff = this.minCutoff + this.beta * speed;
    const a = OneEuro3D._alpha(cutoff, dt);

    const xFiltered = {
      x: a * val.x + (1.0 - a) * this.xPrev.x,
      y: a * val.y + (1.0 - a) * this.xPrev.y,
      z: a * val.z + (1.0 - a) * this.xPrev.z,
    };

    this.xPrev = xFiltered;
    this.tPrev = tSec;
    return { ...xFiltered };
  }
}

export class JsFallbackPipeline {
  constructor() {
    this.filter = new OneEuro3D(0.85, 1.5, 1.0);
    this.reset();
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
    this.lastMoveT = -1e9;
    this.filter.reset();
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

    const pinchRaw = {
      x: (flat[12] + flat[24]) * 0.5,
      y: (flat[13] + flat[25]) * 0.5,
      z: (flat[14] + flat[26]) * 0.5,
    };
    const indexTip = { x: flat[24], y: flat[25], z: flat[26] };

    const need = this.current === "PINCH" && label !== "PINCH" ? (label === "FIST" ? 8 : 5) : 4;
    const events = [];
    let grabTransition = false;
    if (this.candN >= need && label !== this.current) {
      const prev = this.current;
      this.current = label;
      if (prev === "PINCH") {
        this.grabFired = false;
        grabTransition = true;
        events.push({
          action: "RELEASE",
          gesture: "PINCH",
          confidence: conf,
          hand,
          position: { ...pinchRaw },
        });
      }
      const act = STATIC_TO_ACTION[label];
      if (act) {
        const last = this.lastFire[act];
        const cd = act === "GRAB" ? 0.3 : 0.6;
        if (NO_COOLDOWN_ACTIONS.has(act) || last === undefined || tSec - last >= cd) {
          this.lastFire[act] = tSec;
          let pos;
          if (act === "GRAB") {
            pos = { ...pinchRaw };
          } else if (act === "SELECT") {
            pos = { ...indexTip };
          } else {
            pos = { x: flat[27], y: flat[28], z: flat[29] };
          }
          events.push({
            action: act,
            gesture: label,
            confidence: conf,
            hand,
            position: pos,
          });
          if (act === "GRAB") {
            this.grabFired = true;
            grabTransition = true;
          }
          if (act === "ACTIVATE") this.active = true;
          if (act === "CANCEL") this.active = false;
        }
      }
      this.state = this.current === "PINCH" ? "GRABBING" : this.active ? "ACTIVE" : "IDLE";
    }

    if (grabTransition) {
      this.filter.reset();
    }
    const rawPtr = this.current === "PINCH" ? pinchRaw : indexTip;
    const cur = this.filter.filter(rawPtr, tSec);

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
    if (this.state === "NO_HAND") {
      return { gesture: "NO_HAND", raw: "NO_HAND", confidence: 0, state: "NO_HAND", pointer: null, events: [] };
    }
    this.lost += 1;
    if (this.lost < 8) {
      const ptr = this.filter.xPrev ? [this.filter.xPrev.x, this.filter.xPrev.y, this.filter.xPrev.z] : null;
      return { gesture: this.current, raw: "NO_HAND", confidence: 0, state: this.state, pointer: ptr, events: [] };
    }
    const events = [];
    if (this.current === "PINCH") {
      events.push({ action: "RELEASE", gesture: "TRACKING_LOST", confidence: 1, reason: "tracking_lost" });
    }
    this.grabFired = false;
    this.state = "NO_HAND";
    this.current = "UNKNOWN";
    this.cand = "UNKNOWN";
    this.candN = 0;
    this.anchor = null;
    this.filter.reset();
    return { gesture: "NO_HAND", raw: "NO_HAND", confidence: 0, state: "NO_HAND", tracking_lost: true, pointer: null, events };
  }
}

/**
 * @param {{ loadWasm?: () => Promise<any>, onFallback?: (err: unknown) => void }} [options]
 */
export async function createGestureCore(options = {}) {
  const loadWasm = options.loadWasm ?? (() => import("../pkg/kineverse_core.js"));
  try {
    const wasmMod = await loadWasm();
    if (typeof wasmMod.default === "function") await wasmMod.default();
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
    if (options.onFallback) options.onFallback(err);
    else console.warn("[SpaceMotion] Không nạp được Rust WASM, chuyển sang JS Fallback:", err);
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
