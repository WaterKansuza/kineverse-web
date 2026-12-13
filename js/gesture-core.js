/**
 * Rust WASM Gesture Core Loader.
 * Nạp kineverse_core.wasm (wasm-bindgen) với pipeline chống rung 5 tầng:
 *   Unified Knuckle/Palm Anchor -> [A] Outlier Gate -> [B] Active Zone Gain
 *   -> [C] OneEuro XY (tách khỏi Z) -> [D] Rubber-Band Deadzone + Retroactive Lock.
 * Có bản dự phòng 1:1 bằng JS nếu trình duyệt không nạp được WASM.
 */

const STATIC_TO_ACTION = Object.freeze({
  OPEN_PALM: "ACTIVATE",
  PINCH: "GRAB",
  FIST: "CANCEL",
  POINTING: "SELECT",
  TWO_FINGERS: "SWITCH_MODE",
});

const NO_COOLDOWN_ACTIONS = new Set(["RELEASE", "CANCEL", "RESET"]);
const WASM_CACHE_VERSION = "3";
const DEFAULT_SENSITIVITY = 1.35;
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

function smoothingAlpha(cutoff, dt) {
  const safeDt = Math.max(dt, 1e-4);
  const tau = 1.0 / (2.0 * Math.PI * Math.max(cutoff, 1e-3));
  return 1.0 / (1.0 + tau / safeDt);
}

class OneEuro1D {
  constructor(minCutoff = 1.0, beta = 1.0, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.xPrev = null;
    this.dxPrev = 0;
    this.tPrev = 0;
  }

  reset() {
    this.xPrev = null;
    this.dxPrev = 0;
    this.tPrev = 0;
  }

  filter(val, tSec) {
    if (this.xPrev === null) {
      this.xPrev = val;
      this.dxPrev = 0;
      this.tPrev = tSec;
      return val;
    }
    const dt = Math.max(tSec - this.tPrev, 1e-4);
    const aD = smoothingAlpha(this.dCutoff, dt);
    const dxRaw = (val - this.xPrev) / dt;
    const dxF = aD * dxRaw + (1 - aD) * this.dxPrev;
    this.dxPrev = dxF;
    const cutoff = this.minCutoff + this.beta * Math.abs(dxF);
    const a = smoothingAlpha(cutoff, dt);
    const xF = a * val + (1 - a) * this.xPrev;
    this.xPrev = xF;
    this.tPrev = tSec;
    return xF;
  }
}

export class OneEuro3D {
  constructor(minCutoff = 0.85, beta = 1.5, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.zFilter = new OneEuro1D(0.3, 0.5, 1.0);
    this.reset();
  }

  reset() {
    this.xPrev = null;
    this.dxPrev = { x: 0, y: 0, z: 0 };
    this.tPrev = 0;
    this.zFilter?.reset();
  }

  static _alpha(cutoff, dt) {
    return smoothingAlpha(cutoff, dt);
  }

  velocityXY() {
    return [this.dxPrev.x, this.dxPrev.y];
  }

  filter(val, tSec) {
    return this.filterWithCutoff(val, tSec, this.minCutoff);
  }

  filterWithCutoff(val, tSec, minCutoffOverride = this.minCutoff) {
    const zF = this.zFilter.filter(val.z ?? 0, tSec);
    if (!this.xPrev) {
      this.xPrev = { x: val.x, y: val.y, z: zF };
      this.dxPrev = { x: 0, y: 0, z: 0 };
      this.tPrev = tSec;
      return { ...this.xPrev };
    }

    const dt = Math.max(tSec - this.tPrev, 1e-4);
    const aD = smoothingAlpha(this.dCutoff, dt);
    const dxRaw = (val.x - this.xPrev.x) / dt;
    const dyRaw = (val.y - this.xPrev.y) / dt;
    const dxF = aD * dxRaw + (1 - aD) * this.dxPrev.x;
    const dyF = aD * dyRaw + (1 - aD) * this.dxPrev.y;
    this.dxPrev = { x: dxF, y: dyF, z: 0 };

    // Speed computed ONLY on XY so noisy MediaPipe Z never opens the XY filter
    const speed = Math.hypot(dxF, dyF);
    const cutoff = minCutoffOverride + this.beta * speed;
    const a = smoothingAlpha(cutoff, dt);

    const xFiltered = {
      x: a * val.x + (1 - a) * this.xPrev.x,
      y: a * val.y + (1 - a) * this.xPrev.y,
      z: zF,
    };

    this.xPrev = xFiltered;
    this.tPrev = tSec;
    return { ...xFiltered };
  }
}

function stablePointerAnchorJs(flat) {
  return {
    x: 0.5 * flat[15] + 0.25 * flat[27] + 0.25 * flat[0],
    y: 0.5 * flat[16] + 0.25 * flat[28] + 0.25 * flat[1],
    z: 0.5 * flat[17] + 0.25 * flat[29] + 0.25 * flat[2],
  };
}

class OutlierGateJs {
  constructor() {
    this.rejectedCount = 0;
    this.reset();
  }

  reset() {
    this.prevPos = null;
    this.vel = [0, 0];
    this.prevT = 0;
    this.prevPalmSize = null;
    this.prevHand = null;
    this.consecutiveRejects = 0;
  }

  filter(raw, palmSize, hand, tSec) {
    if (!this.prevPos) {
      this.prevPos = { ...raw };
      this.vel = [0, 0];
      this.prevT = tSec;
      this.prevPalmSize = palmSize;
      this.prevHand = hand;
      this.consecutiveRejects = 0;
      return { pos: { ...raw }, hardReset: false };
    }

    const dt = clip(tSec - this.prevT, 0.001, 0.1);
    const pred = {
      x: this.prevPos.x + this.vel[0] * dt,
      y: this.prevPos.y + this.vel[1] * dt,
      z: this.prevPos.z,
    };
    const err = Math.hypot(raw.x - pred.x, raw.y - pred.y);
    const palmJump =
      this.prevPalmSize > 1e-4 && Math.abs(palmSize - this.prevPalmSize) / this.prevPalmSize > 0.25;
    const handFlipped = this.prevHand !== null && this.prevHand !== hand;

    if (err > 0.10 || palmJump || handFlipped) {
      if (this.consecutiveRejects < 2) {
        this.consecutiveRejects += 1;
        this.rejectedCount += 1;
        this.prevPos = { ...pred };
        this.prevT = tSec;
        return { pos: pred, hardReset: false };
      }
      this.prevPos = { ...raw };
      this.vel = [0, 0];
      this.prevT = tSec;
      this.prevPalmSize = palmSize;
      this.prevHand = hand;
      this.consecutiveRejects = 0;
      return { pos: { ...raw }, hardReset: true };
    }

    const instVx = (raw.x - this.prevPos.x) / dt;
    const instVy = (raw.y - this.prevPos.y) / dt;
    this.vel = [0.5 * instVx + 0.5 * this.vel[0], 0.5 * instVy + 0.5 * this.vel[1]];
    this.prevPos = { ...raw };
    this.prevT = tSec;
    this.prevPalmSize = palmSize;
    this.prevHand = hand;
    this.consecutiveRejects = 0;
    return { pos: { ...raw }, hardReset: false };
  }
}

class RubberBandDeadzoneJs {
  constructor(rIn = 0.005) {
    this.rIn = rIn;
    this.vLock = 0.08;
    this.lockDelayS = 0.15;
    this.reset();
  }

  reset() {
    this.anchor = null;
    this.rCurrent = this.rIn;
    this.slowSince = null;
  }

  apply(x, y, speed, tSec) {
    if (speed < this.vLock) {
      if (this.slowSince === null) this.slowSince = tSec;
      if (tSec - this.slowSince >= this.lockDelayS) {
        this.rCurrent += (this.rIn - this.rCurrent) * 0.25;
      }
    } else {
      this.slowSince = null;
      this.rCurrent += (this.rIn * 0.30 - this.rCurrent) * 0.35;
    }

    if (!this.anchor) {
      this.anchor = [x, y];
      return [x, y];
    }

    let [ax, ay] = this.anchor;
    const dx = x - ax;
    const dy = y - ay;
    const d = Math.hypot(dx, dy);
    if (d > this.rCurrent && d > 1e-6) {
      const pull = this.rCurrent / d;
      ax = x - dx * pull;
      ay = y - dy * pull;
      this.anchor = [ax, ay];
    }
    return [ax, ay];
  }
}

class PointerHistoryJs {
  constructor() {
    this.entries = [];
  }

  reset() {
    this.entries.length = 0;
  }

  push(tSec, pos) {
    this.entries.push({ t: tSec, pos: { ...pos } });
    if (this.entries.length > 16) this.entries.shift();
  }

  atOrBefore(targetT) {
    if (this.entries.length === 0) return null;
    let best = null;
    for (const e of this.entries) {
      if (e.t <= targetT) best = e.pos;
    }
    return best ?? this.entries[0].pos;
  }
}

class PinchOnsetTrackerJs {
  constructor() {
    this.ratioFilter = new OneEuro1D(2.5, 8.0, 1.2);
    this.reset();
  }

  reset() {
    this.ratioFilter.reset();
    this.prevR = null;
    this.prevT = 0;
    this.onsetPos = null;
    this.onsetT = -1e9;
  }

  update(rawRatio, curPtr, isPinching, tSec) {
    const r = this.ratioFilter.filter(rawRatio, tSec);
    if (this.prevR !== null) {
      const dt = Math.max(tSec - this.prevT, 1e-4);
      const drDt = (r - this.prevR) / dt;
      if (!isPinching && r < 0.60 && drDt < -0.45 && tSec - this.onsetT > 0.25) {
        this.onsetPos = { ...curPtr };
        this.onsetT = tSec;
      }
    }
    this.prevR = r;
    this.prevT = tSec;
    const tighten = !isPinching && tSec - this.onsetT < 0.25 && r < 0.62;
    return { r, tighten };
  }

  takeOnsetPos(tSec) {
    const pos = tSec - this.onsetT <= 0.30 ? this.onsetPos : null;
    this.onsetPos = null;
    return pos;
  }
}

class LandmarkSmoother21Js {
  constructor() {
    this.filters = Array.from({ length: 21 }, () => new OneEuro3D(2.0, 6.0, 1.2));
  }

  reset() {
    for (const f of this.filters) f.reset();
  }

  filterAll(flat, tSec) {
    const out = new Float32Array(63);
    for (let i = 0; i < 21; i++) {
      const p = this.filters[i].filter(
        { x: flat[i * 3], y: flat[i * 3 + 1], z: flat[i * 3 + 2] },
        tSec
      );
      out[i * 3] = p.x;
      out[i * 3 + 1] = p.y;
      out[i * 3 + 2] = p.z;
    }
    return out;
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

  return { label, conf, pinchRatio };
}

class JsSingleEngine {
  constructor() {
    this.lmSmoother = new LandmarkSmoother21Js();
    this.outlierGate = new OutlierGateJs();
    this.filter = new OneEuro3D(0.65, 7.0, 1.2);
    this.deadzone = new RubberBandDeadzoneJs(0.005);
    this.history = new PointerHistoryJs();
    this.pinchOnset = new PinchOnsetTrackerJs();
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
    this.lastPtr = null;
    this.lastDragPos = null;
    this.lmSmoother.reset();
    this.outlierGate.reset();
    this.filter.reset();
    this.deadzone.reset();
    this.history.reset();
    this.pinchOnset.reset();
  }

  isPinching() {
    return this.current === "PINCH";
  }

  isGrabbing() {
    return this.current === "PINCH" && this.grabFired;
  }

  step(flat, aspect, hand, sensitivity, tSec) {
    const smoothFlat = this.lmSmoother.filterAll(flat, tSec);
    const { label: rawLabel, conf, pinchRatio } = extractFeaturesJs(smoothFlat, aspect, this.isPinching());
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

    // Stream 2: Unified knuckle/palm anchor -> [A] OutlierGate -> [B] Gain -> [C] OneEuro XY -> [D] RubberBand
    const rawAnchor = stablePointerAnchorJs(flat);
    const palmSize = Math.hypot(flat[0] - flat[27], flat[1] - flat[28], flat[2] - flat[29]);
    const { pos: cleanRaw, hardReset } = this.outlierGate.filter(rawAnchor, palmSize, hand, tSec);

    if (hardReset) {
      this.filter.reset();
      this.deadzone.reset();
      this.history.reset();
      this.lastDragPos = null;
    }

    const s = clip(sensitivity, 1.0, 2.0);
    const gained = {
      x: clip(0.5 + (cleanRaw.x - 0.5) * s, 0, 1),
      y: clip(0.5 + (cleanRaw.y - 0.5) * s, 0, 1),
      z: cleanRaw.z,
    };

    const onsetRef = this.lastPtr ?? gained;
    const { tighten } = this.pinchOnset.update(pinchRatio, onsetRef, this.isPinching(), tSec);
    const filtered = this.filter.filterWithCutoff(gained, tSec, tighten ? 0.20 : this.filter.minCutoff);
    const [vx, vy] = this.filter.velocityXY();
    const speed = Math.hypot(vx, vy);
    const [outX, outY] = this.deadzone.apply(filtered.x, filtered.y, speed, tSec);
    const cur = { x: outX, y: outY, z: filtered.z };
    this.lastPtr = cur;
    this.history.push(tSec, cur);

    const need = this.current === "PINCH" && label !== "PINCH" ? (label === "FIST" ? 8 : 5) : 4;
    const events = [];

    if (this.candN >= need && label !== this.current) {
      const prev = this.current;
      this.current = label;
      if (prev === "PINCH") {
        this.grabFired = false;
        const relPos = this.history.atOrBefore(tSec - 0.085) ?? cur;
        events.push({
          action: "RELEASE",
          gesture: "PINCH",
          confidence: conf,
          hand,
          position: { ...relPos },
        });
      }
      const act = STATIC_TO_ACTION[label];
      if (act) {
        const last = this.lastFire[act];
        const cd = act === "GRAB" ? 0.3 : 0.6;
        if (NO_COOLDOWN_ACTIONS.has(act) || last === undefined || tSec - last >= cd) {
          this.lastFire[act] = tSec;
          const evPos =
            act === "GRAB"
              ? this.pinchOnset.takeOnsetPos(tSec) ?? this.history.atOrBefore(tSec - 0.10) ?? cur
              : cur;
          events.push({
            action: act,
            gesture: label,
            confidence: conf,
            hand,
            position: { ...evPos },
          });
          if (act === "GRAB") this.grabFired = true;
          if (act === "ACTIVATE") this.active = true;
          if (act === "CANCEL") this.active = false;
        }
      }
      this.state = this.current === "PINCH" ? "GRABBING" : this.active ? "ACTIVE" : "IDLE";
    }

    let moveDelta = null;
    if (this.isGrabbing() && label === "PINCH") {
      if (!this.lastDragPos || events.length > 0) {
        this.lastDragPos = { ...cur };
      } else {
        const dx = cur.x - this.lastDragPos.x;
        const dy = cur.y - this.lastDragPos.y;
        if (Math.hypot(dx, dy) > 1e-5) {
          this.lastDragPos = { ...cur };
          moveDelta = { dx: +(dx * 640).toFixed(2), dy: +(dy * 480).toFixed(2), pos: { ...cur } };
        }
      }
    } else {
      this.lastDragPos = null;
    }

    return { label, conf, cur, cleanRaw, vel: [vx, vy], events, moveDelta };
  }

  onLost() {
    if (this.state === "NO_HAND") {
      return { lost: false, gesture: "NO_HAND", state: "NO_HAND", ptr: null, events: [] };
    }
    this.lost += 1;
    if (this.lost < 8) {
      const ptr = this.lastPtr ? [this.lastPtr.x, this.lastPtr.y, this.lastPtr.z] : null;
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
    this.lastPtr = null;
    this.lastDragPos = null;
    this.lmSmoother.reset();
    this.outlierGate.reset();
    this.filter.reset();
    this.deadzone.reset();
    this.history.reset();
    this.pinchOnset.reset();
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
    this.sensitivity = DEFAULT_SENSITIVITY;
  }

  setSensitivity(s) {
    const n = Number(s);
    if (Number.isFinite(n) && n > 0) {
      this.sensitivity = clip(n, 1.0, 2.0);
    }
  }

  reset() {
    this.primary.reset();
    this.secondary.reset();
    this.twoHand.reset();
    this.wasTwoHandActive = false;
  }

  _buildSingleResponse(stepRes, hand, secondary = null) {
    const { label, conf, cur, cleanRaw, vel, events, moveDelta } = stepRes;
    if (moveDelta) {
      events.push({
        action: "MOVE",
        gesture: "PINCH_DRAG",
        confidence: 0.95,
        hand,
        dx: moveDelta.dx,
        dy: moveDelta.dy,
        position: moveDelta.pos,
      });
    }

    return {
      gesture: this.primary.current,
      raw: label,
      confidence: conf,
      state: this.primary.state,
      two_hand: false,
      gain_applied: true,
      outliers_rejected: this.primary.outlierGate.rejectedCount,
      pointer: [cur.x, cur.y, cur.z],
      raw_pointer: [cleanRaw.x, cleanRaw.y, cleanRaw.z],
      velocity: [vel[0], vel[1]],
      secondary_pointer: secondary ? [secondary.cur.x, secondary.cur.y, secondary.cur.z] : null,
      raw_secondary_pointer: secondary
        ? [secondary.cleanRaw.x, secondary.cleanRaw.y, secondary.cleanRaw.z]
        : null,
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
    const stepRes = this.primary.step(flat, aspect, hand, this.sensitivity, tSec);
    return this._buildSingleResponse(stepRes, hand, null);
  }

  processTwoHands(flat1, hand1, score1, flat2, hand2, score2, aspect, tSec) {
    if (!flat1 || flat1.length < 63) return this.onHandLost(tSec);
    if (!flat2 || flat2.length < 63) return this.process(flat1, aspect, hand1, score1, tSec);

    const step1 = this.primary.step(flat1, aspect, hand1, this.sensitivity, tSec);
    const step2 = this.secondary.step(flat2, aspect, hand2, this.sensitivity, tSec);

    if (this.primary.isPinching() && this.secondary.isPinching()) {
      const releasePrev = !this.wasTwoHandActive && this.primary.isGrabbing();
      this.wasTwoHandActive = true;
      this.primary.lastDragPos = null;

      const res = this.twoHand.update(step1.cur, step2.cur, true);
      const events = [];
      if (releasePrev) {
        const relPos = this.primary.history.atOrBefore(tSec - 0.085) ?? step1.cur;
        events.push({
          action: "RELEASE",
          gesture: "PINCH",
          confidence: step1.conf,
          hand: hand1,
          position: { ...relPos },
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

      const rawMid = [
        (step1.cleanRaw.x + step2.cleanRaw.x) * 0.5,
        (step1.cleanRaw.y + step2.cleanRaw.y) * 0.5,
        (step1.cleanRaw.z + step2.cleanRaw.z) * 0.5,
      ];

      return {
        gesture: res.gesture,
        raw: res.gesture,
        confidence: avgConf,
        state: "TWO_HAND",
        axis_lock: res.axisLock,
        two_hand: true,
        gain_applied: true,
        outliers_rejected:
          this.primary.outlierGate.rejectedCount + this.secondary.outlierGate.rejectedCount,
        pointer: [res.center.x, res.center.y, res.center.z],
        raw_pointer: rawMid,
        velocity: [0, 0],
        primary_pointer: [step1.cur.x, step1.cur.y, step1.cur.z],
        secondary_pointer: [step2.cur.x, step2.cur.y, step2.cur.z],
        raw_primary_pointer: [step1.cleanRaw.x, step1.cleanRaw.y, step1.cleanRaw.z],
        raw_secondary_pointer: [step2.cleanRaw.x, step2.cleanRaw.y, step2.cleanRaw.z],
        events,
      };
    }

    if (this.wasTwoHandActive) {
      this.twoHand.reset();
      this.wasTwoHandActive = false;
    }

    return this._buildSingleResponse(step1, hand1, step2);
  }

  onHandLost(tSec) {
    const r1 = this.primary.onLost();
    this.secondary.onLost();
    this.twoHand.reset();
    this.wasTwoHandActive = false;
    return {
      gesture: r1.gesture,
      raw: "NO_HAND",
      confidence: 0,
      state: r1.state,
      tracking_lost: r1.lost,
      two_hand: false,
      gain_applied: true,
      outliers_rejected: this.primary.outlierGate.rejectedCount,
      pointer: r1.ptr,
      raw_pointer: null,
      velocity: [0, 0],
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
    let currentSensitivity = DEFAULT_SENSITIVITY;

    const runTwoHandFallback = (err, flat1, hand1, score1, flat2, hand2, score2, aspect, tSec) => {
      if (!twoHandWarned) {
        twoHandWarned = true;
        console.warn("[SpaceMotion] WASM process_two_hands không khả dụng, dùng JS fallback cho 2 tay:", err);
      }
      if (!twoHandFallback) {
        twoHandFallback = new JsFallbackPipeline();
        twoHandFallback.setSensitivity(currentSensitivity);
      }
      const t0 = performance.now();
      const res = twoHandFallback.processTwoHands(flat1, hand1, score1, flat2, hand2, score2, aspect, tSec);
      return { backend: "js-fallback", elapsedUs: (performance.now() - t0) * 1000, ...res };
    };

    return {
      backend: "rust-wasm",
      setSensitivity(s) {
        const n = Number(s);
        if (Number.isFinite(n) && n > 0) {
          currentSensitivity = clip(n, 1.0, 2.0);
          if (typeof pipeline.set_sensitivity === "function") {
            try {
              pipeline.set_sensitivity(currentSensitivity);
            } catch {}
          }
          twoHandFallback?.setSensitivity(currentSensitivity);
        }
      },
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
      setSensitivity(s) {
        fb.setSensitivity(s);
      },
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
