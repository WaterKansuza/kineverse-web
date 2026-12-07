/**
 * Glove ESP32 Input Adapter: Web Serial API (Chrome/Edge, 115200 baud) + Mock Simulator.
 * Delegates DSP, calibration, debouncing, and IMU cooldowns to GloveProcessor.
 */
import { GloveProcessor, classifyGlovePattern } from "./glove-processor.js";

export { classifyGlovePattern };

export class GloveController {
  constructor({ onEvent, onState, processor = new GloveProcessor() }) {
    this.onEvent = onEvent;
    this.onState = onState;
    this.processor = processor;
    this.port = null;
    this.reader = null;
    this.reading = false;
    this.mockTimer = null;
  }

  static isSerialSupported() {
    return typeof navigator !== "undefined" && "serial" in navigator;
  }

  async connectSerial() {
    if (!GloveController.isSerialSupported()) {
      throw new Error("Trình duyệt không hỗ trợ Web Serial API (hãy dùng Chrome hoặc Edge trên máy tính).");
    }
    this.stopMock();
    this.processor.reset();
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
    this.processor.startCalibration(performance.now(), seconds * 1000);
    this.onState?.({ calibrating: true, detail: `Xòe tay rồi nắm chặt trong ${seconds}s...` });
  }

  startMockAuto() {
    this.stopMock();
    this.processor.reset();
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
        this.processor.setPointer(
          0.5 + Math.sin(tick * 0.12) * 0.14,
          0.5 + Math.cos(tick * 0.12) * 0.08,
          0.2
        );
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
    this.processSample(raw, [0, 0, 1, 0, 0, 0], { immediate: true });
  }

  triggerImuSwipe(dir) {
    const ev = this.processor.triggerImuSwipe(dir, performance.now());
    if (ev) this.onEvent?.(ev);
  }

  processSample(raw, imu, opts = {}) {
    const res = this.processor.processSample(raw, imu, performance.now(), opts);
    if (res.calibrationFinished) {
      this.onState?.({ calibrating: false, detail: res.calibrationFinished.detail });
    }
    for (const ev of res.events) {
      this.onEvent?.(ev);
    }
    if (res.state) {
      this.onState?.(res.state);
    }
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
      try {
        this.reader.releaseLock();
      } catch {}
      await closed.catch(() => {});
    }
  }
}
