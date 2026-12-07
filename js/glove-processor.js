/**
 * Pure, clock-injected GloveProcessor module for ESP32 5-finger flex + 6-axis IMU packets.
 */

const GLOVE_ACTION_MAP = Object.freeze({
  OPEN_PALM: "ACTIVATE",
  PINCH: "GRAB",
  FIST: "CANCEL",
  POINTING: "SELECT",
  TWO_FINGERS: "SWITCH_MODE",
});

const NO_COOLDOWN_ACTIONS = new Set(["RELEASE", "CANCEL", "RESET"]);

const IMU_SWIPE_ACTION = Object.freeze({
  LEFT: "MOVE_LEFT",
  RIGHT: "MOVE_RIGHT",
  UP: "MOVE_UP",
  DOWN: "MOVE_DOWN",
});

/**
 * @param {boolean[]} bent
 * @param {number[]} curls
 * @returns {{ label: string, confidence: number }}
 */
export function classifyGlovePattern(bent, curls) {
  const [th, ix, md, rg, pk] = bent;
  let label = "UNKNOWN";
  if (!ix && !md && !rg && !pk) label = "OPEN_PALM";
  else if (ix && md && rg && pk) label = "FIST";
  else if (th && ix && !md && !rg && !pk) label = "PINCH";
  else if (!ix && md && rg && pk) label = "POINTING";
  else if (!ix && !md && rg && pk) label = "TWO_FINGERS";
  else return { label: "UNKNOWN", confidence: 0 };

  const conf = Math.min(...curls.map((c) => Math.max(0, Math.min(1, 0.6 + 0.8 * Math.abs(c - 0.5)))));
  return { label, confidence: conf };
}

export class GloveProcessor {
  /**
   * @param {Object} [opts]
   */
  constructor(opts = {}) {
    this.alpha = opts.alpha ?? 0.4;
    this.bendHi = opts.bendHi ?? 0.6;
    this.bendLo = opts.bendLo ?? 0.45;
    this.stableFrames = opts.stableFrames ?? 3;
    this.cooldownMs = opts.cooldownMs ?? { default: 500, GRAB: 250 };
    this.moveIntervalMs = opts.moveIntervalMs ?? 50;
    this.moveDeadzone = opts.moveDeadzone ?? 0.004;
    this.imuThreshold = opts.imuThreshold ?? 180;
    this.imuCooldownMs = opts.imuCooldownMs ?? 700;
    this.minCalSamples = opts.minCalSamples ?? 15;
    this.minCalSpan = opts.minCalSpan ?? 250;

    this.lo = [800, 800, 800, 800, 800];
    this.hi = [3000, 3000, 3000, 3000, 3000];
    this.reset();
  }

  reset() {
    this.ema = [0, 0, 0, 0, 0];
    this.bent = [false, false, false, false, false];
    this.currentGesture = "UNKNOWN";
    this.cand = "UNKNOWN";
    this.candN = 0;
    this.grabFired = false;
    this.pointer = { x: 0.5, y: 0.5, z: 0.2 };
    this.moveAnchor = null;
    this.lastMoveMs = -1e9;
    this.lastActionMs = {};
    this.lastImuSwipeMs = -1e9;
    this.calSamples = [];
    this.calUntil = 0;
  }

  /**
   * @param {number} x
   * @param {number} y
   * @param {number} [z]
   */
  setPointer(x, y, z = 0.2) {
    this.pointer = { x, y, z };
  }

  /**
   * @param {number} nowMs
   * @param {number} [durationMs]
   */
  startCalibration(nowMs, durationMs = 5000) {
    this.calSamples = [];
    this.calUntil = nowMs + durationMs;
  }

  /**
   * @param {"LEFT" | "RIGHT" | "UP" | "DOWN"} dir
   * @param {number} nowMs
   * @returns {Object | null}
   */
  triggerImuSwipe(dir, nowMs) {
    const action = IMU_SWIPE_ACTION[dir];
    if (!action) return null;
    if (nowMs - this.lastImuSwipeMs < this.imuCooldownMs) return null;
    this.lastImuSwipeMs = nowMs;
    return {
      source: "glove",
      action,
      gesture: "IMU_SWIPE_" + dir,
      confidence: 0.92,
      position: { ...this.pointer },
    };
  }

  /**
   * @param {number[]} raw
   * @param {number[] | null | undefined} imu
   * @param {number} nowMs
   * @param {{ immediate?: boolean }} [opts]
   * @returns {{ events: Object[], state: Object, calibrationFinished?: { ok: boolean, detail: string } }}
   */
  processSample(raw, imu, nowMs, opts = {}) {
    if (!Array.isArray(raw) || raw.length !== 5) {
      return { events: [], state: null };
    }

    let calibrationFinished;
    if (this.calUntil > 0) {
      this.calSamples.push([...raw]);
      if (nowMs >= this.calUntil) {
        calibrationFinished = this._finishCalibration();
      }
    }

    const immediate = Boolean(opts.immediate);
    for (let i = 0; i < 5; i++) {
      const span = this.hi[i] - this.lo[i];
      let c = Math.abs(span) < 1e-6 ? 0 : (raw[i] - this.lo[i]) / span;
      c = Math.max(0, Math.min(1, c));
      this.ema[i] = immediate ? c : this.alpha * c + (1 - this.alpha) * this.ema[i];
      if (this.ema[i] > this.bendHi) this.bent[i] = true;
      else if (this.ema[i] < this.bendLo) this.bent[i] = false;
    }

    const { label, confidence } = classifyGlovePattern(this.bent, this.ema);
    const events = [];

    if (label === this.cand) {
      this.candN += 1;
    } else {
      this.cand = label;
      this.candN = 1;
    }

    const requiredFrames = immediate ? 1 : this.stableFrames;
    if (this.candN >= requiredFrames && label !== "UNKNOWN" && label !== this.currentGesture) {
      const prev = this.currentGesture;
      this.currentGesture = label;

      if (prev === "PINCH") {
        this.grabFired = false;
        this.moveAnchor = null;
        events.push({
          source: "glove",
          action: "RELEASE",
          gesture: "RELEASE_PINCH",
          confidence,
          position: { ...this.pointer },
        });
      }

      const action = GLOVE_ACTION_MAP[label];
      if (action) {
        const lastMs = this.lastActionMs[action];
        const cd = action === "GRAB" ? (this.cooldownMs.GRAB ?? 250) : (this.cooldownMs.default ?? 500);
        const allowed = immediate || NO_COOLDOWN_ACTIONS.has(action) || lastMs === undefined || nowMs - lastMs >= cd;
        if (allowed) {
          this.lastActionMs[action] = nowMs;
          events.push({
            source: "glove",
            action,
            gesture: label,
            confidence,
            position: { ...this.pointer },
          });
          if (action === "GRAB") {
            this.grabFired = true;
            this.moveAnchor = { ...this.pointer };
            this.lastMoveMs = nowMs;
          }
        }
      }
    } else if (this.currentGesture === "PINCH" && this.grabFired && label === "PINCH") {
      if (!this.moveAnchor) {
        this.moveAnchor = { ...this.pointer };
        this.lastMoveMs = nowMs;
      } else if (nowMs - this.lastMoveMs >= this.moveIntervalMs) {
        const dx = this.pointer.x - this.moveAnchor.x;
        const dy = this.pointer.y - this.moveAnchor.y;
        if (Math.hypot(dx, dy) >= this.moveDeadzone) {
          this.moveAnchor = { ...this.pointer };
          this.lastMoveMs = nowMs;
          events.push({
            source: "glove",
            action: "MOVE",
            gesture: "PINCH_DRAG",
            confidence,
            dx: +(dx * 640).toFixed(2),
            dy: +(dy * 480).toFixed(2),
            position: { ...this.pointer },
          });
        }
      }
    }

    if (Array.isArray(imu) && imu.length >= 6 && this.currentGesture === "OPEN_PALM") {
      const gy = Number(imu[4]) || 0;
      const gz = Number(imu[5]) || 0;
      const absY = Math.abs(gy);
      const absZ = Math.abs(gz);
      if (absZ >= this.imuThreshold && absZ >= absY) {
        const swipeEv = this.triggerImuSwipe(gz > 0 ? "RIGHT" : "LEFT", nowMs);
        if (swipeEv) events.push(swipeEv);
      } else if (absY >= this.imuThreshold) {
        const swipeEv = this.triggerImuSwipe(gy > 0 ? "UP" : "DOWN", nowMs);
        if (swipeEv) events.push(swipeEv);
      }
    }

    const state = {
      gesture: this.currentGesture,
      raw: label,
      confidence,
      curls: [...this.ema],
      bent: [...this.bent],
    };
    return calibrationFinished ? { events, state, calibrationFinished } : { events, state };
  }

  _finishCalibration() {
    const samples = this.calSamples;
    this.calUntil = 0;
    if (samples.length < this.minCalSamples) {
      return { ok: false, detail: "Calibration thất bại: ít mẫu" };
    }
    for (let i = 0; i < 5; i++) {
      const col = samples.map((s) => s[i]);
      const lo = Math.min(...col);
      const hi = Math.max(...col);
      if (hi - lo > this.minCalSpan) {
        this.lo[i] = lo;
        this.hi[i] = hi;
      }
    }
    return { ok: true, detail: "Calibration găng tay hoàn tất" };
  }
}
