/**
 * Glove ESP32 Input: hỗ trợ kết nối phần cứng thật qua Web Serial API (Chrome/Edge, 115200 baud)
 * VÀ chế độ Glove Simulator (5 ngón tay + IMU swipe) để demo cơ chế khi chưa có phần cứng.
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

export class GloveController {
  constructor({ onEvent, onState }) {
    this.onEvent = onEvent;
    this.onState = onState;
    this.port = null;
    this.reader = null;
    this.reading = false;
    this.mockTimer = null;
    this.ema = [0, 0, 0, 0, 0];
    this.bent = [false, false, false, false, false];
    this.lo = [800, 800, 800, 800, 800];
    this.hi = [3000, 3000, 3000, 3000, 3000];
    this.lastGesture = "UNKNOWN";
    this.pointer = { x: 0.5, y: 0.5, z: 0.2 };
    this.calSamples = [];
    this.calUntil = 0;
  }

  static isSerialSupported() {
    return typeof navigator !== "undefined" && "serial" in navigator;
  }

  async connectSerial() {
    if (!GloveController.isSerialSupported()) {
      throw new Error("Trình duyệt không hỗ trợ Web Serial API (hãy dùng Chrome hoặc Edge trên máy tính).");
    }
    this.stopMock();
    this.port = await navigator.serial.requestPort();
    await this.port.open({ baudRate: 115200 });
    this.reading = true;
    this.onState?.({ mode: "serial", connected: true, detail: "ESP32 Serial 115200" });
    this._readLoop();
  }

  async disconnect() {
    this.reading = false;
    this.stopMock();
    try {
      if (this.reader) await this.reader.cancel();
    } catch {}
    try {
      if (this.port) await this.port.close();
    } catch {}
    this.port = null;
    this.onState?.({ mode: "idle", connected: false, detail: "Đã ngắt kết nối" });
  }

  startCalibration(seconds = 5) {
    this.calSamples = [];
    this.calUntil = performance.now() + seconds * 1000;
    this.onState?.({ calibrating: true, detail: `Xòe tay rồi nắm chặt trong ${seconds}s...` });
  }

  startMockAuto() {
    this.stopMock();
    this.onState?.({ mode: "mock", connected: true, detail: "Giả lập găng tay ESP32" });
    const seq = [
      { name: "OPEN_PALM", curls: [0.05, 0.05, 0.05, 0.05, 0.05], dur: 1400 },
      { name: "POINTING", curls: [0.9, 0.05, 0.9, 0.9, 0.9], dur: 1100 },
      { name: "PINCH", curls: [0.85, 0.85, 0.1, 0.1, 0.1], dur: 1500 },
      { name: "TWO_FINGERS", curls: [0.9, 0.05, 0.05, 0.9, 0.9], dur: 1100 },
      { name: "FIST", curls: [0.95, 0.95, 0.95, 0.95, 0.95], dur: 1100 },
    ];
    let step = 0;
    let tick = 0;
    this.mockTimer = setInterval(() => {
      const cur = seq[step];
      const raw = cur.curls.map((c, j) => 800 + 2200 * c + Math.sin(tick * 0.4 + j) * 25);
      if (cur.name === "PINCH") {
        this.pointer.x = 0.5 + Math.sin(tick * 0.12) * 0.14;
        this.pointer.y = 0.5 + Math.cos(tick * 0.12) * 0.08;
      }
      this.processSample(raw, [0, 0, 1, 0, 0, 0]);
      tick += 1;
      if (tick * 40 >= cur.dur) {
        tick = 0;
        step = (step + 1) % seq.length;
      }
    }, 40);
  }

  stopMock() {
    if (this.mockTimer) {
      clearInterval(this.mockTimer);
      this.mockTimer = null;
    }
  }

  applyManualCurls(curls01) {
    const raw = curls01.map((c) => 800 + c * 2200);
    this.processSample(raw, [0, 0, 1, 0, 0, 0]);
  }

  triggerImuSwipe(dir) {
    const map = { LEFT: "MOVE_LEFT", RIGHT: "MOVE_RIGHT", UP: "MOVE_UP", DOWN: "MOVE_DOWN" };
    const action = map[dir];
    if (!action) return;
    this.onEvent?.({
      source: "glove",
      action,
      gesture: "IMU_SWIPE_" + dir,
      confidence: 0.92,
      position: { ...this.pointer },
    });
  }

  processSample(raw, imu) {
    if (!Array.isArray(raw) || raw.length !== 5) return;
    if (this.calUntil > 0) {
      this.calSamples.push([...raw]);
      if (performance.now() >= this.calUntil) {
        this._finishCalibration();
      }
    }

    for (let i = 0; i < 5; i++) {
      const span = this.hi[i] - this.lo[i];
      let c = Math.abs(span) < 1e-6 ? 0 : (raw[i] - this.lo[i]) / span;
      c = Math.max(0, Math.min(1, c));
      this.ema[i] = 0.4 * c + 0.6 * this.ema[i];
      if (this.ema[i] > 0.6) this.bent[i] = true;
      else if (this.ema[i] < 0.45) this.bent[i] = false;
    }

    const { label, confidence } = classifyGlovePattern(this.bent, this.ema);
    if (label !== this.lastGesture && label !== "UNKNOWN") {
      if (this.lastGesture === "PINCH") {
        this.onEvent?.({ source: "glove", action: "RELEASE", gesture: "RELEASE_PINCH", confidence, position: { ...this.pointer } });
      }
      const actionMap = {
        OPEN_PALM: "ACTIVATE",
        PINCH: "GRAB",
        FIST: "CANCEL",
        POINTING: "SELECT",
        TWO_FINGERS: "SWITCH_MODE",
      };
      const action = actionMap[label];
      if (action) {
        this.onEvent?.({ source: "glove", action, gesture: label, confidence, position: { ...this.pointer } });
      }
      this.lastGesture = label;
    } else if (label === "PINCH") {
      this.onEvent?.({
        source: "glove",
        action: "MOVE",
        gesture: "PINCH_DRAG",
        confidence,
        dx: 0,
        dy: 0,
        position: { ...this.pointer },
      });
    }

    if (Array.isArray(imu) && imu.length >= 6 && label === "OPEN_PALM") {
      const gz = imu[5];
      if (Math.abs(gz) >= 180) {
        this.triggerImuSwipe(gz > 0 ? "RIGHT" : "LEFT");
      }
    }

    this.onState?.({
      gesture: label,
      confidence,
      curls: [...this.ema],
      bent: [...this.bent],
    });
  }

  _finishCalibration() {
    const samples = this.calSamples;
    this.calUntil = 0;
    if (samples.length < 15) {
      this.onState?.({ calibrating: false, detail: "Calibration thất bại: ít mẫu" });
      return;
    }
    for (let i = 0; i < 5; i++) {
      const col = samples.map((s) => s[i]);
      const lo = Math.min(...col);
      const hi = Math.max(...col);
      if (hi - lo > 250) {
        this.lo[i] = lo;
        this.hi[i] = hi;
      }
    }
    this.onState?.({ calibrating: false, detail: "Calibration găng tay hoàn tất" });
  }

  async _readLoop() {
    const decoder = new TextDecoderStream();
    const closed = this.port.readable.pipeTo(decoder.writable);
    this.reader = decoder.readable.getReader();
    let buffer = "";
    try {
      while (this.reading) {
        const { value, done } = await this.reader.read();
        if (done) break;
        buffer += value;
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const parsed = JSON.parse(trimmed);
            if (Array.isArray(parsed.f)) this.processSample(parsed.f, parsed.imu);
          } catch {}
        }
      }
    } catch (err) {
      this.onState?.({ connected: false, detail: "Mất kết nối Serial: " + err.message });
    } finally {
      try { this.reader.releaseLock(); } catch {}
      await closed.catch(() => {});
    }
  }
}
