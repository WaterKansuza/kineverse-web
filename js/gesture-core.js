/**
 * Rust WASM Gesture Core Loader.
 * Nạp kineverse_core.wasm (wasm-bindgen) để tính toán 21 landmarks -> cử chỉ, OneEuro3D & khóa trục 2 tay.
 * Có bản dự phòng 1:1 bằng JS (OneEuro3D + pinch midpoint + 2-hand axis lock) nếu trình duyệt không nạp được WASM.
 */

const STATIC_TO_ACTION = Object.freeze({
  OPEN_PALM: "ACTIVATE",
  PINCH: "GRAB",
  FIST: "CANCEL",
  POINTING: "SELECT",
  TWO_FINGERS: "SWITCH_MODE",
});

const NO_COOLDOWN_ACTIONS = new Set(["RELEASE", "CANCEL", "RESET"]);
const WASM_CACHE_VERSION = "2";
const FIST_TO_PINCH_GRACE_S = 0.34;
const TIPS = [8, 12, 16, 20];
const PIPS = [6, 10, 14, 18];
const DIPS = [7, 11, 15, 19];
const MCPS = [5, 9, 13, 17];

function clip(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function dist3D(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function vecDot3D(a, b) {
  const na = Math.hypot(a[0], a[1], a[2]);
  const nb = Math.hypot(b[0], b[1], b[2]);
  if (na < 1e-5 || nb < 1e-5) return 0;
  return clip((a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (na * nb), -1, 1);
}

function normalizeAngleDeltaRad(delta) {
  while (delta > Math.PI) delta -= 2 * Math.PI;
  while (delta < -Math.PI) delta += 2 * Math.PI;
  return delta;
}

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

function extractFeaturesJs(flat, aspect, pinching) {
  const p = [];
  for (let i = 0; i < 21; i++) {
    p.push([flat[i * 3] * aspect, flat[i * 3 + 1], flat[i * 3 + 2] * aspect]);
  }
  const handSize = Math.max((dist3D(p[0], p[5]) + dist3D(p[0], p[9]) + dist3D(p[0], p[13])) / 3, 1e-6);

  const ext = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) {
    const tip = p[TIPS[i]];
    const mcp = p[MCPS[i]];
    const pip = p[PIPS[i]];
    const dip = p[DIPS[i]];

    const rMcp = dist3D(tip, p[0]) / Math.max(dist3D(mcp, p[0]), 1e-6);
    const extRadial = clip((rMcp - 1.25) / 0.45, 0, 1);

    const pipValid =
      Math.hypot(pip[0], pip[1], pip[2]) > 1e-4 &&
      dist3D(pip, p[0]) > handSize * 0.25 &&
      dist3D(pip, mcp) > handSize * 0.08 &&
      dist3D(tip, pip) > handSize * 0.05;

    if (pipValid) {
      const v1 = [pip[0] - mcp[0], pip[1] - mcp[1], pip[2] - mcp[2]];
      const v2 = [tip[0] - pip[0], tip[1] - pip[1], tip[2] - pip[2]];
      const align = vecDot3D(v1, v2);
      const alignScore = clip((align - 0.15) / 0.55, 0, 1);

      const pipRatio = dist3D(tip, p[0]) / Math.max(dist3D(pip, p[0]), 1e-6);
      let pipScore = clip((pipRatio - 1.02) / 0.25, 0, 1);

      if (dist3D(dip, p[0]) > handSize * 0.25 && dist3D(tip, p[0]) < dist3D(dip, p[0]) * 0.94) {
        pipScore = Math.min(pipScore, 0.25);
      }

      const combined = extRadial * 0.45 + pipScore * 0.25 + alignScore * 0.3;
      ext[i] = align < 0.2 ? Math.min(combined, 0.4) : combined;
    } else {
      ext[i] = extRadial;
    }
  }

  const pinchRatio = dist3D(p[4], p[8]) / handSize;
  const center = [0, 5, 9, 13, 17].reduce(
    (acc, idx) => [acc[0] + p[idx][0] / 5, acc[1] + p[idx][1] / 5, acc[2] + p[idx][2] / 5],
    [0, 0, 0]
  );
  const mid = [(p[4][0] + p[8][0]) / 2, (p[4][1] + p[8][1]) / 2, (p[4][2] + p[8][2]) / 2];
  const reach = dist3D(mid, center) / handSize;
  const idxOut = dist3D(p[8], p[5]) / handSize;
  const shape =
    0.5 * clip((idxOut - 0.45) / 0.22, 0, 1) +
    0.5 * clip((reach - 0.68) / 0.18, 0, 1);

  const thr = pinching ? 0.5 : 0.36;
  const shapeMin = pinching ? 0.25 : 0.5;

  const indexToPalmRatio = dist3D(p[8], center) / handSize;
  const otherCurled = ext[1] < 0.45 && ext[2] < 0.45 && ext[3] < 0.45;
  const looksLikeFist = ext[0] < 0.35 && otherCurled && indexToPalmRatio < 0.78;
  const blockFistPinch = !pinching && looksLikeFist && pinchRatio > 0.36 * 0.58;

  let label = "UNKNOWN";
  let conf = 0;

  if (!blockFistPinch && pinchRatio < thr && shape >= shapeMin) {
    label = "PINCH";
    conf = Math.min(1, 0.65 + 0.2 * clip(1 - pinchRatio / 0.36, 0, 1) + 0.15 * shape);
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

  return { label, conf };
}

class JsSingleEngine {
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
    this.lastFistT = -1e9;
    this.filter.reset();
  }

  isPinching() {
    return this.current === "PINCH";
  }

  isGrabbing() {
    return this.current === "PINCH" && this.grabFired;
  }

  step(flat, aspect, hand, tSec) {
    const { label: rawLabel, conf } = extractFeaturesJs(flat, aspect, this.isPinching());
    let label = conf < 0.6 ? "UNKNOWN" : rawLabel;

    if (this.state === "NO_HAND") this.state = this.active ? "ACTIVE" : "IDLE";
    this.lost = 0;

    if (label === "FIST") {
      this.lastFistT = tSec;
    }
    if (!this.isPinching() && label === "PINCH" && tSec - this.lastFistT < FIST_TO_PINCH_GRACE_S) {
      label = "UNKNOWN";
      this.cand = "UNKNOWN";
      this.candN = 0;
    }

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
    const rawPtr = this.isPinching() ? pinchRaw : indexTip;
    const cur = this.filter.filter(rawPtr, tSec);

    return { label, conf, cur, events, pinchRaw };
  }

  onLost() {
    if (this.state === "NO_HAND") {
      return { lost: false, gesture: "NO_HAND", state: "NO_HAND", ptr: null, events: [] };
    }
    this.lost += 1;
    if (this.lost < 8) {
      const ptr = this.filter.xPrev ? [this.filter.xPrev.x, this.filter.xPrev.y, this.filter.xPrev.z] : null;
      return { lost: false, gesture: this.current, state: this.state, ptr, events: [] };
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
    this.lastFistT = -1e9;
    this.filter.reset();
    return { lost: true, gesture: "NO_HAND", state: "NO_HAND", ptr: null, events };
  }
}

class JsTwoHandCoordinator {
  constructor() {
    this.reset();
  }

  reset() {
    this.prevDist = null;
    this.prevAngle = null;
    this.cumScale = 0;
    this.cumRotDeg = 0;
    this.axisLock = "NONE";
  }

  update(p1, p2, bothPinch) {
    if (!bothPinch) {
      this.reset();
      return {
        active: false,
        gesture: "NONE",
        axisLock: "NONE",
        scaleDelta: 0,
        scaleFactor: 1,
        rotationDeltaDeg: 0,
        center: { x: 0.5, y: 0.5, z: 0 },
      };
    }

    const dx = p1.x - p2.x;
    const dy = p1.y - p2.y;
    const dist = Math.hypot(dx, dy);
    const angle = Math.atan2(dy, dx);
    const center = {
      x: (p1.x + p2.x) * 0.5,
      y: (p1.y + p2.y) * 0.5,
      z: (p1.z + p2.z) * 0.5,
    };

    let frameScale = 1;
    let frameRotDeg = 0;

    if (this.prevDist !== null && this.prevDist > 0.025) {
      const rawScale = dist / this.prevDist;
      if (Math.abs(rawScale - 1) > 0.005) {
        frameScale = clip(rawScale, 0.9, 1.12);
        this.cumScale += Math.abs(Math.log(frameScale));
      }
    }

    if (this.prevAngle !== null) {
      const dRad = normalizeAngleDeltaRad(angle - this.prevAngle);
      const deg = (dRad * 180) / Math.PI;
      if (Math.abs(deg) > 0.45) {
        frameRotDeg = clip(deg, -12, 12);
        this.cumRotDeg += Math.abs(frameRotDeg);
      }
    }

    if (this.axisLock === "NONE") {
      if (this.cumRotDeg > 7.5 && this.cumScale < 0.06) {
        this.axisLock = "ROTATE";
      } else if (this.cumScale > 0.055 && this.cumRotDeg < 9.0) {
        this.axisLock = "ZOOM";
      }
    }

    this.prevDist = dist;
    this.prevAngle = angle;

    let gesture = "TWO_HAND_PINCH";
    let scaleFactor = 1;
    let scaleDelta = 0;
    let rotationDeltaDeg = 0;

    if (this.axisLock === "ZOOM") {
      gesture = "TWO_HAND_ZOOM";
      scaleFactor = frameScale;
      scaleDelta = (frameScale - 1) * 6.0;
    } else if (this.axisLock === "ROTATE") {
      gesture = "TWO_HAND_ROTATE";
      rotationDeltaDeg = frameRotDeg;
    } else if (Math.abs(Math.log(frameScale)) > 0.012 && Math.abs(frameRotDeg) < 1.5) {
      gesture = "TWO_HAND_ZOOM";
      scaleFactor = frameScale;
      scaleDelta = (frameScale - 1) * 6.0;
    } else if (Math.abs(frameRotDeg) > 1.5 && Math.abs(Math.log(frameScale)) < 0.012) {
      gesture = "TWO_HAND_ROTATE";
      rotationDeltaDeg = frameRotDeg;
    }

    return {
      active: true,
      gesture,
      axisLock: this.axisLock,
      scaleDelta,
      scaleFactor,
      rotationDeltaDeg,
      center,
    };
  }
}

export class JsFallbackPipeline {
  constructor() {
    this.primary = new JsSingleEngine();
    this.secondary = new JsSingleEngine();
    this.twoHand = new JsTwoHandCoordinator();
    this.filter = this.primary.filter;
    this.wasTwoHandActive = false;
    this.anchor = null;
    this.lastMoveT = -1e9;
  }

  reset() {
    this.primary.reset();
    this.secondary.reset();
    this.twoHand.reset();
    this.wasTwoHandActive = false;
    this.anchor = null;
    this.lastMoveT = -1e9;
  }

  _buildSingleResponse(stepRes, hand, tSec, secondaryPtr = null) {
    const { label, conf, cur, events } = stepRes;

    if (this.primary.isGrabbing() && label === "PINCH") {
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

    return {
      gesture: this.primary.current,
      raw: label,
      confidence: conf,
      state: this.primary.state,
      two_hand: false,
      pointer: [cur.x, cur.y, cur.z],
      secondary_pointer: secondaryPtr ? [secondaryPtr.x, secondaryPtr.y, secondaryPtr.z] : null,
      events,
    };
  }

  process(flat, aspect, hand, hscore, tSec) {
    if (!flat || flat.length < 63) return this.onHandLost(tSec);
    if (this.wasTwoHandActive || this.secondary.state !== "NO_HAND") {
      this.twoHand.reset();
      this.wasTwoHandActive = false;
      this.secondary.reset();
    }
    const stepRes = this.primary.step(flat, aspect, hand, tSec);
    return this._buildSingleResponse(stepRes, hand, tSec, null);
  }

  processTwoHands(flat1, hand1, score1, flat2, hand2, score2, aspect, tSec) {
    if (!flat1 || flat1.length < 63) return this.onHandLost(tSec);
    if (!flat2 || flat2.length < 63) return this.process(flat1, aspect, hand1, score1, tSec);

    const step1 = this.primary.step(flat1, aspect, hand1, tSec);
    const step2 = this.secondary.step(flat2, aspect, hand2, tSec);

    if (this.primary.isPinching() && this.secondary.isPinching()) {
      const releasePrev = !this.wasTwoHandActive && this.primary.isGrabbing();
      this.wasTwoHandActive = true;
      this.anchor = null;

      const res = this.twoHand.update(step1.cur, step2.cur, true);
      const events = [];
      if (releasePrev) {
        events.push({
          action: "RELEASE",
          gesture: "PINCH",
          confidence: step1.conf,
          hand: hand1,
          position: { ...step1.pinchRaw },
        });
      }
      const avgConf = (step1.conf + step2.conf) * 0.5;
      if (Math.abs(res.scaleDelta) > 1e-4) {
        events.push({
          action: "SCALE",
          gesture: "TWO_HAND_ZOOM",
          confidence: avgConf,
          hand: "both",
          delta: +res.scaleDelta.toFixed(4),
          scale_factor: +res.scaleFactor.toFixed(4),
          position: res.center,
        });
      } else if (Math.abs(res.rotationDeltaDeg) > 1e-4) {
        events.push({
          action: "ROTATE",
          gesture: "TWO_HAND_ROTATE",
          confidence: avgConf,
          hand: "both",
          dx: +res.rotationDeltaDeg.toFixed(4),
          dy: 0,
          delta: +res.rotationDeltaDeg.toFixed(4),
          position: res.center,
        });
      }

      return {
        gesture: res.gesture,
        raw: res.gesture,
        confidence: avgConf,
        state: "TWO_HAND",
        axis_lock: res.axisLock,
        two_hand: true,
        pointer: [res.center.x, res.center.y, res.center.z],
        primary_pointer: [step1.cur.x, step1.cur.y, step1.cur.z],
        secondary_pointer: [step2.cur.x, step2.cur.y, step2.cur.z],
        events,
      };
    }

    if (this.wasTwoHandActive) {
      this.twoHand.reset();
      this.wasTwoHandActive = false;
    }

    return this._buildSingleResponse(step1, hand1, tSec, step2.cur);
  }

  onHandLost(tSec) {
    const r1 = this.primary.onLost();
    this.secondary.onLost();
    this.twoHand.reset();
    this.wasTwoHandActive = false;
    if (r1.lost || r1.state === "NO_HAND") {
      this.anchor = null;
    }
    return {
      gesture: r1.gesture,
      raw: "NO_HAND",
      confidence: 0,
      state: r1.state,
      tracking_lost: r1.lost,
      two_hand: false,
      pointer: r1.ptr,
      events: r1.events,
    };
  }
}

/**
 * @param {{ loadWasm?: () => Promise<any>, onFallback?: (err: unknown) => void }} [options]
 */
export async function createGestureCore(options = {}) {
  const isDefaultLoader = !options.loadWasm;
  const loadWasm = options.loadWasm ?? (() => import("../pkg/kineverse_core.js"));
  try {
    const wasmMod = await loadWasm();
    let wasmExports = null;
    if (typeof wasmMod.default === "function") {
      if (isDefaultLoader) {
        const wasmUrl = new URL(`../pkg/kineverse_core_bg.wasm?v=${WASM_CACHE_VERSION}`, import.meta.url);
        wasmExports = await wasmMod.default({ module_or_path: wasmUrl });
      } else {
        wasmExports = await wasmMod.default();
      }
    }
    const pipeline = new wasmMod.WasmHandPipeline();
    let twoHandFallback = null;
    let twoHandWarned = false;
    const runTwoHandFallback = (err, flat1, hand1, score1, flat2, hand2, score2, aspect, tSec) => {
      if (!twoHandWarned) {
        twoHandWarned = true;
        console.warn("[SpaceMotion] WASM process_two_hands không khả dụng, dùng JS fallback cho 2 tay:", err);
      }
      if (!twoHandFallback) twoHandFallback = new JsFallbackPipeline();
      const t0 = performance.now();
      const res = twoHandFallback.processTwoHands(flat1, hand1, score1, flat2, hand2, score2, aspect, tSec);
      return { backend: "js-fallback", elapsedUs: (performance.now() - t0) * 1000, ...res };
    };

    return {
      backend: "rust-wasm",
      process(flatArray, aspect, hand, score, tSec) {
        const t0 = performance.now();
        const json = pipeline.process_landmarks(flatArray, aspect, hand || "right", score, tSec);
        const elapsedUs = (performance.now() - t0) * 1000;
        const parsed = JSON.parse(json);
        return { backend: "rust-wasm", elapsedUs, ...parsed };
      },
      processTwoHands(flat1, hand1, score1, flat2, hand2, score2, aspect, tSec) {
        const hasTwoHandExport =
          typeof pipeline.process_two_hands === "function" &&
          (!wasmExports || typeof wasmExports.wasmhandpipeline_process_two_hands === "function");
        if (!hasTwoHandExport) {
          return runTwoHandFallback(
            new Error("missing wasmhandpipeline_process_two_hands export"),
            flat1,
            hand1,
            score1,
            flat2,
            hand2,
            score2,
            aspect,
            tSec
          );
        }
        try {
          const t0 = performance.now();
          const json = pipeline.process_two_hands(
            flat1,
            hand1 || "right",
            score1,
            flat2,
            hand2 || "left",
            score2,
            aspect,
            tSec
          );
          const elapsedUs = (performance.now() - t0) * 1000;
          const parsed = JSON.parse(json);
          return { backend: "rust-wasm", elapsedUs, ...parsed };
        } catch (err) {
          return runTwoHandFallback(err, flat1, hand1, score1, flat2, hand2, score2, aspect, tSec);
        }
      },
      onHandLost(tSec) {
        twoHandFallback?.onHandLost(tSec);
        const t0 = performance.now();
        const json = pipeline.on_hand_lost(tSec);
        const elapsedUs = (performance.now() - t0) * 1000;
        return { backend: "rust-wasm", elapsedUs, ...JSON.parse(json) };
      },
      reset() {
        pipeline.reset();
        twoHandFallback?.reset();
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
      processTwoHands(flat1, hand1, score1, flat2, hand2, score2, aspect, tSec) {
        const t0 = performance.now();
        const res = fb.processTwoHands(flat1, hand1, score1, flat2, hand2, score2, aspect, tSec);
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
