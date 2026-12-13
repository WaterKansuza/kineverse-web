/**
 * 60–120 FPS Display Smoothing & Half-Velocity Prediction (DOM-free):
 * - smoothDamp1D: Analytical critically damped spring (no overshoot, continuous velocity)
 * - SpringCursor2D: Decouples 30 Hz camera detection from 60–120 Hz cursor rendering
 * - LandmarkSkeletonSmoother: Dedicated Stream 3 smoother (OneEuro2D + outlier clamp + 60 FPS spring)
 *   so all 21 hand landmarks on #cam-preview look rock-steady when still and crisp when moving.
 */

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function alpha(cutoff, dt) {
  const safeDt = Math.max(dt, 1e-4);
  const tau = 1.0 / (2.0 * Math.PI * Math.max(cutoff, 1e-3));
  return 1.0 / (1.0 + tau / safeDt);
}

/**
 * Critically damped spring step (Unity SmoothDamp analytical approximation).
 * @param {number} current
 * @param {number} target
 * @param {number} velocity
 * @param {number} smoothTime
 * @param {number} dt
 */
export function smoothDamp1D(current, target, velocity, smoothTime, dt) {
  const safeDt = Math.max(1e-4, Math.min(dt, 0.1));
  const st = Math.max(0.005, smoothTime);
  const omega = 2.0 / st;
  const x = omega * safeDt;
  const exp = 1.0 / (1.0 + x + 0.48 * x * x + 0.235 * x * x * x);

  const change = current - target;
  const temp = (velocity + omega * change) * safeDt;
  const nextVel = (velocity - omega * temp) * exp;
  const nextVal = target + (change + temp) * exp;

  return { value: nextVal, velocity: nextVel };
}

class OneEuro2DFilter {
  constructor(minCutoff = 1.0, beta = 6.0, dCutoff = 1.2) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.xPrev = null;
    this.dxPrev = [0, 0];
    this.tPrev = 0;
  }

  reset() {
    this.xPrev = null;
    this.dxPrev = [0, 0];
    this.tPrev = 0;
  }

  filter(x, y, tSec) {
    if (!this.xPrev) {
      this.xPrev = [x, y];
      this.dxPrev = [0, 0];
      this.tPrev = tSec;
      return [x, y];
    }
    const dt = Math.max(tSec - this.tPrev, 1e-4);
    const aD = alpha(this.dCutoff, dt);
    const dxRaw = (x - this.xPrev[0]) / dt;
    const dyRaw = (y - this.xPrev[1]) / dt;
    const dxF = aD * dxRaw + (1 - aD) * this.dxPrev[0];
    const dyF = aD * dyRaw + (1 - aD) * this.dxPrev[1];
    this.dxPrev = [dxF, dyF];

    const speed = Math.hypot(dxF, dyF);
    const cutoff = this.minCutoff + this.beta * speed;
    const a = alpha(cutoff, dt);
    const xf = a * x + (1 - a) * this.xPrev[0];
    const yf = a * y + (1 - a) * this.xPrev[1];
    this.xPrev = [xf, yf];
    this.tPrev = tSec;
    return [xf, yf];
  }
}

export class SpringCursor2D {
  /**
   * @param {{ smoothTime?: number }} [opts]
   */
  constructor(opts = {}) {
    this.smoothTime = opts.smoothTime ?? 0.042;
    this.reset();
  }

  reset() {
    this.active = false;
    this.x = 0.5;
    this.y = 0.5;
    this.vx = 0;
    this.vy = 0;
    this.tx = 0.5;
    this.ty = 0.5;
    this.tvx = 0;
    this.tvy = 0;
    this.lastSampleT = 0;
    this.lastStepT = 0;
  }

  /**
   * @param {number} x
   * @param {number} y
   * @param {number} [vx]
   * @param {number} [vy]
   * @param {number} [sampleTSec]
   */
  setTarget(x, y, vx = 0, vy = 0, sampleTSec = performance.now() / 1000) {
    const cx = clamp(Number(x) || 0, 0, 1);
    const cy = clamp(Number(y) || 0, 0, 1);
    if (!this.active) {
      this.active = true;
      this.x = cx;
      this.y = cy;
      this.vx = 0;
      this.vy = 0;
      this.lastStepT = sampleTSec;
    }
    this.tx = cx;
    this.ty = cy;
    this.tvx = clamp(Number(vx) || 0, -4, 4);
    this.tvy = clamp(Number(vy) || 0, -4, 4);
    this.lastSampleT = sampleTSec;
  }

  /**
   * @param {number} [nowSec]
   * @returns {number[] | null}
   */
  step(nowSec = performance.now() / 1000) {
    if (!this.active) return null;
    const dt = Math.max(1e-4, Math.min(nowSec - this.lastStepT, 0.1));
    this.lastStepT = nowSec;

    // Half-velocity prediction capped at 33ms (one 30 Hz camera frame)
    const lead = Math.min(Math.max(0, nowSec - this.lastSampleT), 0.033);
    const predX = clamp(this.tx + 0.5 * this.tvx * lead, 0, 1);
    const predY = clamp(this.ty + 0.5 * this.tvy * lead, 0, 1);

    const sx = smoothDamp1D(this.x, predX, this.vx, this.smoothTime, dt);
    const sy = smoothDamp1D(this.y, predY, this.vy, this.smoothTime, dt);
    this.x = clamp(sx.value, 0, 1);
    this.y = clamp(sy.value, 0, 1);
    this.vx = sx.velocity;
    this.vy = sy.velocity;
    return [this.x, this.y];
  }
}

class SingleSkeletonState {
  constructor(smoothTime = 0.038) {
    this.smoothTime = smoothTime;
    this.filters = Array.from({ length: 21 }, () => new OneEuro2DFilter(1.0, 6.0, 1.2));
    this.cur = null;
    this.vel = Array.from({ length: 21 }, () => [0, 0]);
    this.target = null;
    this.prevRaw = null;
    this.rejects = 0;
    this.lastStepT = 0;
  }

  reset() {
    for (const f of this.filters) f.reset();
    this.cur = null;
    for (let i = 0; i < 21; i++) this.vel[i] = [0, 0];
    this.target = null;
    this.prevRaw = null;
    this.rejects = 0;
    this.lastStepT = 0;
  }

  update(rawLms, tSec) {
    if (!Array.isArray(rawLms) || rawLms.length < 21) return;

    // Quick palm-center outlier gate for the preview skeleton
    if (this.prevRaw && this.rejects < 2) {
      const jump = Math.hypot(rawLms[9][0] - this.prevRaw[9][0], rawLms[9][1] - this.prevRaw[9][1]);
      if (jump > 0.14) {
        this.rejects += 1;
        return;
      }
    }
    const hardReset = this.rejects >= 2;
    this.rejects = 0;
    this.prevRaw = rawLms.map((p) => [p[0], p[1], p[2] ?? 0]);

    if (hardReset) {
      for (const f of this.filters) f.reset();
      this.cur = null;
    }

    const nextTarget = new Array(21);
    for (let i = 0; i < 21; i++) {
      const [fx, fy] = this.filters[i].filter(rawLms[i][0], rawLms[i][1], tSec);
      nextTarget[i] = [fx, fy, rawLms[i][2] ?? 0];
    }
    this.target = nextTarget;

    if (!this.cur) {
      this.cur = nextTarget.map((p) => [...p]);
      this.lastStepT = tSec;
    }
  }

  sample(nowSec) {
    if (!this.cur || !this.target) return null;
    const dt = Math.max(1e-4, Math.min(nowSec - this.lastStepT, 0.1));
    this.lastStepT = nowSec;
    for (let i = 0; i < 21; i++) {
      const sx = smoothDamp1D(this.cur[i][0], this.target[i][0], this.vel[i][0], this.smoothTime, dt);
      const sy = smoothDamp1D(this.cur[i][1], this.target[i][1], this.vel[i][1], this.smoothTime, dt);
      this.cur[i][0] = sx.value;
      this.cur[i][1] = sy.value;
      this.cur[i][2] = this.target[i][2];
      this.vel[i][0] = sx.velocity;
      this.vel[i][1] = sy.velocity;
    }
    return this.cur;
  }
}

export class LandmarkSkeletonSmoother {
  /**
   * @param {{ smoothTime?: number }} [opts]
   */
  constructor(opts = {}) {
    const st = opts.smoothTime ?? 0.038;
    this.hands = [new SingleSkeletonState(st), new SingleSkeletonState(st)];
    this.activeCount = 0;
  }

  reset() {
    this.hands[0].reset();
    this.hands[1].reset();
    this.activeCount = 0;
  }

  /**
   * @param {Array<Array<number[]>> | null} handsLms
   * @param {number} [tSec]
   */
  updateTargets(handsLms, tSec = performance.now() / 1000) {
    if (!Array.isArray(handsLms) || handsLms.length === 0) {
      this.reset();
      return;
    }
    const count = Math.min(2, handsLms.length);
    this.activeCount = count;
    for (let i = 0; i < count; i++) {
      this.hands[i].update(handsLms[i], tSec);
    }
    for (let i = count; i < 2; i++) {
      this.hands[i].reset();
    }
  }

  /**
   * @param {number} [nowSec]
   * @returns {Array<Array<number[]>> | null}
   */
  sample(nowSec = performance.now() / 1000) {
    if (this.activeCount === 0) return null;
    const out = [];
    for (let i = 0; i < this.activeCount; i++) {
      const s = this.hands[i].sample(nowSec);
      if (s) out.push(s);
    }
    return out.length > 0 ? out : null;
  }
}
