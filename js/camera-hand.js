/**
 * Camera Hand Controller:
 * - Chạy MediaPipe Tasks Vision JS (@mediapipe/tasks-vision) với file ./models/hand_landmarker.task
 * - Đẩy 21 landmarks vào Rust WASM (gesture-core.js) để tính toán tốc độ cao
 * - Hỗ trợ chế độ Synthetic Demo Hand để kiểm thử cơ chế không cần webcam
 */

const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

export class CameraHandController {
  constructor({ videoEl, canvasEl, gestureCore, onResult, onStatus }) {
    this.videoEl = videoEl;
    this.canvasEl = canvasEl;
    this.ctx = canvasEl.getContext("2d");
    this.core = gestureCore;
    this.onResult = onResult;
    this.onStatus = onStatus;

    this.landmarker = null;
    this.stream = null;
    this.running = false;
    this.syntheticMode = false;
    this.rafId = 0;
    this.lastDetectMs = 0;
    this.lastVideoTime = -1;
    this.detectIntervalMs = 33; // ~30 FPS mượt mà mà vẫn nhường GPU cho WebGL 3D
    this.flatBuf = new Float32Array(63);
  }

  async ensureModel() {
    if (this.landmarker) return;
    this.onStatus?.("Đang tải MediaPipe HandLandmarker...");
    const vision = await import("../vendor/mediapipe/vision_bundle.mjs");
    const fileset = await vision.FilesetResolver.forVisionTasks(
      "./vendor/mediapipe/wasm"
    );
    this.landmarker = await vision.HandLandmarker.createFromOptions(fileset, {
      baseOptions: {
        modelAssetPath: "./models/hand_landmarker.task",
        delegate: "GPU",
      },
      runningMode: "VIDEO",
      numHands: 1,
      minHandDetectionConfidence: 0.6,
      minTrackingConfidence: 0.5,
    });
  }

  async startWebcam() {
    this.stop();
    const requestId = this.requestId;
    this.syntheticMode = false;
    await this.ensureModel();
    if (requestId !== this.requestId) return;
    this.onStatus?.("Đang mở Webcam...");
    let timeout;
    const request = navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" },
      audio: false,
    }).then(stream => {
      if (requestId !== this.requestId) {
        stream.getTracks().forEach(track => track.stop());
        throw new Error("Da huy yeu cau camera");
      }
      return stream;
    });
    try {
      this.stream = await Promise.race([request, new Promise((_, reject) => {
        timeout = setTimeout(() => {
          this.requestId++;
          reject(new Error("Webcam timeout (15s). Hay cho phep Camera trong trinh duyet."));
        }, 15000);
      })]);
    } finally { clearTimeout(timeout); }
    this.videoEl.srcObject = this.stream;
    await this.videoEl.play();
    this.core.reset();
    this.running = true;
    this.onStatus?.("Webcam đang hoạt động · " + this.core.backend);
    this._loopWebcam();
  }

  startSyntheticDemo() {
    this.stop();
    this.syntheticMode = true;
    this.running = true;
    this.core.reset();
    this.onStatus?.("Chế độ tay giả lập (Synthetic -> Rust WASM)");
    const tStart = performance.now();

    const step = () => {
      if (!this.running || !this.syntheticMode) return;
      const elapsed = (performance.now() - tStart) / 1000;
      const cycle = elapsed % 9.0;
      let pose = "OPEN_PALM";
      let cx = 0.5;
      let cy = 0.56;
      if (cycle > 1.2 && cycle <= 2.4) {
        pose = "POINTING";
        cx = 0.45;
        cy = 0.52;
      } else if (cycle > 2.4 && cycle <= 6.2) {
        pose = "PINCH";
        const p = (cycle - 2.4) / 3.8;
        cx = 0.36 + 0.28 * p;
        cy = 0.55 - 0.1 * Math.sin(p * Math.PI);
      } else if (cycle > 6.2 && cycle <= 7.5) {
        pose = "TWO_FINGERS";
      } else if (cycle > 7.5) {
        pose = "FIST";
      }

      const lms = makeSyntheticHand(cx, cy, pose);
      for (let i = 0; i < 21; i++) {
        this.flatBuf[i * 3] = lms[i][0];
        this.flatBuf[i * 3 + 1] = lms[i][1];
        this.flatBuf[i * 3 + 2] = lms[i][2];
      }
      const res = this.core.process(this.flatBuf, 640 / 480, "right", 0.98, elapsed);
      this._drawFrame(null, lms, res, true);
      this.onResult?.(res);
      this.rafId = requestAnimationFrame(step);
    };
    this.rafId = requestAnimationFrame(step);
  }

  stop() {
    this.requestId = (this.requestId || 0) + 1;
    this.running = false;
    this.syntheticMode = false;
    this.lastVideoTime = -1;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    this.videoEl.srcObject = null;
    this._clearCanvas();
  }

  _loopWebcam() {
    const tick = (nowMs) => {
      if (!this.running || this.syntheticMode) return;
      this.rafId = requestAnimationFrame(tick);
      if (this.videoEl.readyState < 2) return;
      if (this.videoEl.currentTime === this.lastVideoTime) return;
      if (nowMs - this.lastDetectMs < this.detectIntervalMs) return;
      this.lastDetectMs = nowMs;
      this.lastVideoTime = this.videoEl.currentTime;

      const tSec = nowMs / 1000;
      const detected = this.landmarker.detectForVideo(this.videoEl, Math.round(nowMs));
      const w = this.videoEl.videoWidth || 640;
      const h = this.videoEl.videoHeight || 480;

      if (detected.landmarks && detected.landmarks.length > 0) {
        const rawLm = detected.landmarks[0];
        const handCat = detected.handednesses?.[0]?.[0];
        const hand = (handCat?.categoryName || "right").toLowerCase();
        const hscore = handCat?.score ?? 0.95;

        // Lật X giống gương (flip=true) để tay phải di chuyển sang phải màn hình tự nhiên
        const mirrored = [];
        for (let i = 0; i < 21; i++) {
          const mx = 1 - rawLm[i].x;
          const my = rawLm[i].y;
          const mz = rawLm[i].z;
          this.flatBuf[i * 3] = mx;
          this.flatBuf[i * 3 + 1] = my;
          this.flatBuf[i * 3 + 2] = mz;
          mirrored.push([mx, my, mz]);
        }
        const res = this.core.process(this.flatBuf, w / h, hand, hscore, tSec);
        this._drawFrame(this.videoEl, mirrored, res, false);
        this.onResult?.(res);
      } else {
        const res = this.core.onHandLost(tSec);
        this._drawFrame(this.videoEl, null, res, false);
        this.onResult?.(res);
      }
    };
    this.rafId = requestAnimationFrame(tick);
  }

  _clearCanvas() {
    const { width, height } = this.canvasEl;
    this.ctx.fillStyle = "#09101d";
    this.ctx.fillRect(0, 0, width, height);
  }

  _drawFrame(videoEl, lms, res, isDemo) {
    const { width: W, height: H } = this.canvasEl;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, W, H);

    if (videoEl) {
      ctx.save();
      ctx.translate(W, 0);
      ctx.scale(-1, 1);
      ctx.globalAlpha = 0.72;
      ctx.drawImage(videoEl, 0, 0, W, H);
      ctx.restore();
    } else {
      ctx.fillStyle = "#09101d";
      ctx.fillRect(0, 0, W, H);
    }

    if (lms) {
      ctx.strokeStyle = res.gesture === "PINCH" ? "#fb923c" : "#38bdf8";
      ctx.lineWidth = 2;
      for (const [a, b] of HAND_CONNECTIONS) {
        ctx.beginPath();
        ctx.moveTo(lms[a][0] * W, lms[a][1] * H);
        ctx.lineTo(lms[b][0] * W, lms[b][1] * H);
        ctx.stroke();
      }
      for (let i = 0; i < 21; i++) {
        const isTip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
        ctx.fillStyle = isTip ? "#f97316" : "#f8fafc";
        ctx.beginPath();
        ctx.arc(lms[i][0] * W, lms[i][1] * H, isTip ? 4 : 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    if (res.pointer) {
      ctx.strokeStyle = "#22d3ee";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(res.pointer[0] * W, res.pointer[1] * H, 10, 0, Math.PI * 2);
      ctx.stroke();
    }

    if (isDemo) {
      ctx.fillStyle = "rgba(251, 191, 36, 0.85)";
      ctx.font = "600 11px ui-monospace, monospace";
      ctx.fillText("SYNTHETIC HAND", 10, 18);
    }
  }
}

function makeSyntheticHand(cx, cy, pose) {
  const lm = Array.from({ length: 21 }, () => [cx, cy, 0]);
  lm[0] = [cx, cy + 0.22, 0];
  lm[5] = [cx - 0.08, cy - 0.04, 0];
  lm[9] = [cx, cy - 0.06, 0];
  lm[13] = [cx + 0.07, cy - 0.03, 0];
  lm[17] = [cx + 0.13, cy + 0.02, 0];

  const ext = {
    OPEN_PALM: [1, 1, 1, 1],
    POINTING: [1, 0, 0, 0],
    TWO_FINGERS: [1, 1, 0, 0],
    FIST: [0, 0, 0, 0],
    PINCH: [0.6, 1, 1, 1],
  }[pose] || [1, 1, 1, 1];

  const tips = [8, 12, 16, 20];
  const mcps = [5, 9, 13, 17];
  tips.forEach((t, idx) => {
    const mx = lm[mcps[idx]][0];
    const my = lm[mcps[idx]][1];
    const len = ext[idx] ? 0.24 : 0.03;
    lm[t] = [mx, my - len, 0];
    lm[t - 1] = [mx, my - len * 0.65, 0];
    lm[t - 2] = [mx, my - len * 0.35, 0];
  });

  if (pose === "PINCH") {
    lm[4] = [cx - 0.04, cy - 0.18, 0];
    lm[8] = [cx - 0.035, cy - 0.175, 0];
  } else if (pose === "FIST") {
    lm[4] = [cx - 0.03, cy - 0.03, 0];
  } else {
    lm[4] = [cx - 0.17, cy - 0.02, 0];
  }
  return lm;
}
