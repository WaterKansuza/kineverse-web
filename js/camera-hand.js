/**
 * Camera Hand Controller:
 * - Chạy MediaPipe Tasks Vision JS (offline tại ../vendor/mediapipe/ & ./models/hand_landmarker.task)
 * - Tự động fallback GPU -> CPU nếu WebGL GPU delegate không khả dụng
 * - Dùng requestVideoFrameCallback + mediaTime thật của camera để triệt tiêu frame trùng & lệch dt
 * - Tách luồng render preview 60–120 FPS (LandmarkSkeletonSmoother) khỏi nhịp detect 30 FPS
 * - Hỗ trợ theo dõi tối đa 2 bàn tay (numHands: 2) và Synthetic Demo Hand (1 tay + 2 tay Zoom/Rotate)
 */

import {
  clampSensitivity,
  computeActiveZoneMargin,
  DEFAULT_CAMERA_SENSITIVITY,
  remapCameraResult,
} from "./camera-mapping.js";
import { LandmarkSkeletonSmoother } from "./motion-smoother.js";

const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

function fillFlatBuffer(rawLm, flatBuf, mirror = true) {
  const pts = new Array(21);
  for (let i = 0; i < 21; i++) {
    const mx = mirror ? 1 - rawLm[i].x : rawLm[i].x;
    const my = rawLm[i].y;
    const mz = rawLm[i].z;
    flatBuf[i * 3] = mx;
    flatBuf[i * 3 + 1] = my;
    flatBuf[i * 3 + 2] = mz;
    pts[i] = [mx, my, mz];
  }
  return pts;
}

function fillFlatFromPts(pts, flatBuf) {
  for (let i = 0; i < 21; i++) {
    flatBuf[i * 3] = pts[i][0];
    flatBuf[i * 3 + 1] = pts[i][1];
    flatBuf[i * 3 + 2] = pts[i][2];
  }
}

export class CameraHandController {
  constructor({
    videoEl,
    canvasEl,
    gestureCore,
    onResult,
    onStatus,
    sensitivity = DEFAULT_CAMERA_SENSITIVITY,
  }) {
    this.videoEl = videoEl;
    this.canvasEl = canvasEl;
    this.ctx = canvasEl.getContext("2d");
    this.core = gestureCore;
    this.onResult = onResult;
    this.onStatus = onStatus;
    this.sensitivity = clampSensitivity(sensitivity);
    this.core?.setSensitivity?.(this.sensitivity);

    this.landmarker = null;
    this.delegateMode = "GPU";
    this.stream = null;
    this.running = false;
    this.syntheticMode = false;
    this.rafId = 0;
    this.detectRafId = 0;
    this.vfcId = 0;
    this.lastDetectMs = 0;
    this.lastVideoTime = -1;
    this.lastMediaTime = -1;
    this.detectIntervalMs = 30;
    this.flatBuf = new Float32Array(63);
    this.flatBuf2 = new Float32Array(63);
    this.requestId = 0;

    this.skeletonSmoother = new LandmarkSkeletonSmoother({ smoothTime: 0.038 });
    this.latestResult = null;
    this.fpsWindowStartMs = 0;
    this.fpsWindowFrames = 0;
    this.baseStatusText = "";
    this.lowLightWarned = false;
  }

  setSensitivity(value) {
    this.sensitivity = clampSensitivity(value);
    this.core?.setSensitivity?.(this.sensitivity);
    if (!this.running) {
      this._clearCanvas();
    }
  }

  _emitResult(handsLms, rawRes, nowSec) {
    const mappedRes = rawRes.gain_applied ? rawRes : remapCameraResult(rawRes, this.sensitivity);
    this.latestResult = mappedRes;
    this.skeletonSmoother.updateTargets(handsLms, nowSec);
    this.onResult?.(mappedRes);
  }

  _startPreviewRenderLoop() {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    const renderTick = (nowMs) => {
      if (!this.running) return;
      this.rafId = requestAnimationFrame(renderTick);
      const smoothedHands = this.skeletonSmoother.sample(nowMs / 1000);
      this._drawFrame(
        this.syntheticMode ? null : this.videoEl,
        smoothedHands,
        this.latestResult,
        this.syntheticMode
      );
    };
    this.rafId = requestAnimationFrame(renderTick);
  }

  async ensureModel() {
    if (this.landmarker) return;
    this.onStatus?.("Đang tải MediaPipe HandLandmarker (2 tay)...");
    const vision = await import("../vendor/mediapipe/vision_bundle.mjs");
    const fileset = await vision.FilesetResolver.forVisionTasks("./vendor/mediapipe/wasm");
    try {
      this.landmarker = await vision.HandLandmarker.createFromOptions(fileset, {
        baseOptions: {
          modelAssetPath: "./models/hand_landmarker.task",
          delegate: "GPU",
        },
        runningMode: "VIDEO",
        numHands: 2,
        minHandDetectionConfidence: 0.6,
        minHandPresenceConfidence: 0.6,
        minTrackingConfidence: 0.55,
      });
      this.delegateMode = "GPU";
    } catch {
      this.onStatus?.("GPU không khả dụng, chuyển MediaPipe sang CPU fallback...");
      this.landmarker = await vision.HandLandmarker.createFromOptions(fileset, {
        baseOptions: {
          modelAssetPath: "./models/hand_landmarker.task",
          delegate: "CPU",
        },
        runningMode: "VIDEO",
        numHands: 2,
        minHandDetectionConfidence: 0.55,
        minHandPresenceConfidence: 0.55,
        minTrackingConfidence: 0.5,
      });
      this.delegateMode = "CPU";
    }
  }

  async startWebcam() {
    this.stop();
    const requestId = this.requestId;
    this.syntheticMode = false;
    await this.ensureModel();
    if (requestId !== this.requestId) return;
    this.onStatus?.("Đang mở Webcam...");
    let timeout;
    const request = navigator.mediaDevices
      .getUserMedia({
        video: {
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 30 },
          facingMode: "user",
        },
        audio: false,
      })
      .then((stream) => {
        if (requestId !== this.requestId) {
          stream.getTracks().forEach((track) => track.stop());
          throw new Error("Da huy yeu cau camera");
        }
        return stream;
      });
    try {
      this.stream = await Promise.race([
        request,
        new Promise((_, reject) => {
          timeout = setTimeout(() => {
            this.requestId++;
            reject(new Error("Webcam timeout (15s). Hay cho phep Camera trong trinh duyet."));
          }, 15000);
        }),
      ]);
    } finally {
      clearTimeout(timeout);
    }
    this.videoEl.srcObject = this.stream;
    await this.videoEl.play();
    this.core.reset();
    this.core.setSensitivity?.(this.sensitivity);
    this.running = true;
    this.lastMediaTime = -1;
    this.fpsWindowStartMs = performance.now();
    this.fpsWindowFrames = 0;
    this.lowLightWarned = false;
    this.baseStatusText = `Webcam (${this.delegateMode}) · ${this.core.backend}`;
    this.onStatus?.(this.baseStatusText);
    this._startPreviewRenderLoop();
    this._loopWebcam();
  }

  startSyntheticDemo() {
    this.stop();
    this.syntheticMode = true;
    this.running = true;
    this.core.reset();
    this.core.setSensitivity?.(this.sensitivity);
    this.onStatus?.(`Tay giả lập (1 & 2 tay -> ${this.core.backend})`);
    const tStart = performance.now();
    this._startPreviewRenderLoop();

    const step = (nowMs) => {
      if (!this.running || !this.syntheticMode) return;
      this.detectRafId = requestAnimationFrame(step);
      const elapsed = (nowMs - tStart) / 1000;
      const nowSec = nowMs / 1000;
      const cycle = elapsed % 14.2;

      if (cycle > 5.6 && cycle <= 11.8) {
        let p1x = 0.64;
        let p1y = 0.52;
        let p2x = 0.36;
        let p2y = 0.52;

        if (cycle <= 8.8) {
          const p = (cycle - 5.6) / 3.2;
          const spread = 0.1 + 0.16 * Math.sin(p * Math.PI);
          p1x = 0.5 + spread;
          p2x = 0.5 - spread;
        } else {
          const p = (cycle - 8.8) / 3.0;
          const angle = Math.sin(p * Math.PI * 2) * 0.65;
          const radius = 0.18;
          p1x = 0.5 + radius * Math.cos(angle);
          p1y = 0.52 + radius * Math.sin(angle);
          p2x = 0.5 - radius * Math.cos(angle);
          p2y = 0.52 - radius * Math.sin(angle);
        }

        const lms1 = makeSyntheticHand(p1x, p1y, "PINCH");
        const lms2 = makeSyntheticHand(p2x, p2y, "PINCH");
        fillFlatFromPts(lms1, this.flatBuf);
        fillFlatFromPts(lms2, this.flatBuf2);

        const res = this.core.processTwoHands(
          this.flatBuf,
          "right",
          0.98,
          this.flatBuf2,
          "left",
          0.98,
          640 / 480,
          elapsed
        );
        this._emitResult([lms1, lms2], res, nowSec);
        return;
      }

      let pose = "OPEN_PALM";
      let cx = 0.5;
      let cy = 0.56;
      if (cycle > 1.2 && cycle <= 2.4) {
        pose = "POINTING";
        cx = 0.45;
        cy = 0.52;
      } else if (cycle > 2.4 && cycle <= 5.6) {
        pose = "PINCH";
        const p = (cycle - 2.4) / 3.2;
        cx = 0.36 + 0.28 * p;
        cy = 0.55 - 0.1 * Math.sin(p * Math.PI);
      } else if (cycle > 11.8 && cycle <= 13.0) {
        pose = "TWO_FINGERS";
      } else if (cycle > 13.0) {
        pose = "FIST";
      }

      const lms = makeSyntheticHand(cx, cy, pose);
      fillFlatFromPts(lms, this.flatBuf);
      const res = this.core.process(this.flatBuf, 640 / 480, "right", 0.98, elapsed);
      this._emitResult([lms], res, nowSec);
    };
    this.detectRafId = requestAnimationFrame(step);
  }

  stop() {
    this.requestId = (this.requestId || 0) + 1;
    this.running = false;
    this.syntheticMode = false;
    this.lastVideoTime = -1;
    this.lastMediaTime = -1;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    if (this.detectRafId) cancelAnimationFrame(this.detectRafId);
    if (this.vfcId && typeof this.videoEl?.cancelVideoFrameCallback === "function") {
      try {
        this.videoEl.cancelVideoFrameCallback(this.vfcId);
      } catch {}
    }
    this.rafId = 0;
    this.detectRafId = 0;
    this.vfcId = 0;
    this.skeletonSmoother.reset();
    this.latestResult = null;
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    if (this.videoEl) this.videoEl.srcObject = null;
    this._clearCanvas();
  }

  _processCameraFrame(nowMs, rawMediaTimeSec) {
    if (this.videoEl.readyState < 2 || !this.landmarker) return;
    const tSec =
      rawMediaTimeSec > this.lastMediaTime
        ? rawMediaTimeSec
        : Math.max(this.lastMediaTime + 1e-4, nowMs / 1000);
    this.lastMediaTime = tSec;

    this.fpsWindowFrames += 1;
    const elapsedWin = nowMs - this.fpsWindowStartMs;
    if (elapsedWin >= 2000) {
      const fps = Math.round((this.fpsWindowFrames * 1000) / elapsedWin);
      this.fpsWindowFrames = 0;
      this.fpsWindowStartMs = nowMs;
      if (fps < 24 && !this.lowLightWarned) {
        this.lowLightWarned = true;
        this.onStatus?.(`${this.baseStatusText} · Ánh sáng yếu (${fps} FPS)`);
      } else if (fps >= 24 && this.lowLightWarned) {
        this.lowLightWarned = false;
        this.onStatus?.(this.baseStatusText);
      }
    }

    const detected = this.landmarker.detectForVideo(this.videoEl, Math.round(nowMs));
    const w = this.videoEl.videoWidth || 640;
    const h = this.videoEl.videoHeight || 480;
    const nowSec = nowMs / 1000;

    const count = detected.landmarks?.length || 0;
    if (count >= 2) {
      const parsed = detected.landmarks.slice(0, 2).map((rawLm, idx) => {
        const handCat = detected.handednesses?.[idx]?.[0];
        const rawLabel = (handCat?.categoryName || (idx === 0 ? "Right" : "Left")).toLowerCase();
        // Đảo nhãn tay khi lật gương để tay phải vật lý luôn báo "right"
        const hand = rawLabel === "left" ? "right" : "left";
        return {
          rawLm,
          hand,
          score: handCat?.score ?? 0.95,
        };
      });
      parsed.sort((a, b) => (a.hand === b.hand ? 0 : a.hand === "right" ? -1 : 1));

      const mirrored1 = fillFlatBuffer(parsed[0].rawLm, this.flatBuf, true);
      const mirrored2 = fillFlatBuffer(parsed[1].rawLm, this.flatBuf2, true);
      const res = this.core.processTwoHands(
        this.flatBuf,
        parsed[0].hand,
        parsed[0].score,
        this.flatBuf2,
        parsed[1].hand,
        parsed[1].score,
        w / h,
        tSec
      );
      this._emitResult([mirrored1, mirrored2], res, nowSec);
    } else if (count === 1) {
      const rawLm = detected.landmarks[0];
      const handCat = detected.handednesses?.[0]?.[0];
      const rawLabel = (handCat?.categoryName || "Right").toLowerCase();
      const hand = rawLabel === "left" ? "right" : "left";
      const hscore = handCat?.score ?? 0.95;

      const mirrored = fillFlatBuffer(rawLm, this.flatBuf, true);
      const res = this.core.process(this.flatBuf, w / h, hand, hscore, tSec);
      this._emitResult([mirrored], res, nowSec);
    } else {
      const res = this.core.onHandLost(tSec);
      this._emitResult(null, res, nowSec);
    }
  }

  _loopWebcam() {
    if (typeof this.videoEl?.requestVideoFrameCallback === "function") {
      const onFrame = (nowMs, metadata) => {
        if (!this.running || this.syntheticMode) return;
        this.vfcId = this.videoEl.requestVideoFrameCallback(onFrame);
        const mediaT = Number.isFinite(metadata?.mediaTime) ? metadata.mediaTime : nowMs / 1000;
        this._processCameraFrame(nowMs, mediaT);
      };
      this.vfcId = this.videoEl.requestVideoFrameCallback(onFrame);
      return;
    }

    const tick = (nowMs) => {
      if (!this.running || this.syntheticMode) return;
      this.detectRafId = requestAnimationFrame(tick);
      if (this.videoEl.readyState < 2) return;
      if (this.videoEl.currentTime === this.lastVideoTime) return;
      if (nowMs - this.lastDetectMs < this.detectIntervalMs) return;
      this.lastDetectMs = nowMs;
      this.lastVideoTime = this.videoEl.currentTime;
      this._processCameraFrame(nowMs, this.videoEl.currentTime);
    };
    this.detectRafId = requestAnimationFrame(tick);
  }

  _clearCanvas() {
    const { width, height } = this.canvasEl;
    this.ctx.fillStyle = "#09101d";
    this.ctx.fillRect(0, 0, width, height);
    this._drawActiveZone(this.ctx, width, height);
  }

  _drawActiveZone(ctx, W, H) {
    const margin = computeActiveZoneMargin(this.sensitivity);
    if (margin <= 0.002) return;
    const x = margin * W;
    const y = margin * H;
    const rw = (1 - 2 * margin) * W;
    const rh = (1 - 2 * margin) * H;
    ctx.save();
    ctx.strokeStyle = "rgba(56, 189, 248, 0.55)";
    ctx.lineWidth = 1.25;
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(x, y, rw, rh);
    ctx.setLineDash([]);
    ctx.fillStyle = "rgba(56, 189, 248, 0.78)";
    ctx.font = "600 10px ui-monospace, monospace";
    ctx.fillText(`ACTIVE ${this.sensitivity.toFixed(2)}x`, x + 5, y + rh - 5);
    ctx.restore();
  }

  _drawFrame(videoEl, handsLms, res, isDemo) {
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

    this._drawActiveZone(ctx, W, H);

    if (Array.isArray(handsLms)) {
      const activeColor =
        res?.gesture === "PINCH" || res?.gesture === "TWO_HAND_ROTATE"
          ? "#fb923c"
          : res?.gesture === "TWO_HAND_ZOOM"
          ? "#22d3ee"
          : "#38bdf8";

      for (const lms of handsLms) {
        ctx.strokeStyle = activeColor;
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
    }

    const p1 = res?.raw_primary_pointer ?? res?.primary_pointer;
    const p2 = res?.raw_secondary_pointer ?? res?.secondary_pointer;
    if (res?.two_hand && p1 && p2) {
      ctx.save();
      ctx.strokeStyle =
        res.gesture === "TWO_HAND_ROTATE"
          ? "#fbbf24"
          : res.gesture === "TWO_HAND_ZOOM"
          ? "#22d3ee"
          : "#60a5fa";
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(p1[0] * W, p1[1] * H);
      ctx.lineTo(p2[0] * W, p2[1] * H);
      ctx.stroke();
      ctx.restore();
    }

    const ptr = res?.raw_pointer ?? res?.pointer;
    if (ptr) {
      ctx.strokeStyle = res?.gesture === "TWO_HAND_ROTATE" ? "#fbbf24" : "#22d3ee";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(ptr[0] * W, ptr[1] * H, 10, 0, Math.PI * 2);
      ctx.stroke();
    }

    if (isDemo || res?.two_hand) {
      ctx.fillStyle = "rgba(251, 191, 36, 0.9)";
      ctx.font = "600 11px ui-monospace, monospace";
      const badge =
        res?.gesture === "TWO_HAND_ZOOM"
          ? "2-HAND ZOOM"
          : res?.gesture === "TWO_HAND_ROTATE"
          ? "2-HAND ROTATE"
          : isDemo
          ? "SYNTHETIC HAND"
          : "2-HAND PINCH";
      ctx.fillText(badge, 10, 18);
    }
  }
}

function makeSyntheticHand(cx, cy, pose) {
  const lm = Array.from({ length: 21 }, () => [cx, cy, 0]);
  lm[0] = [cx, cy + 0.22, 0];
  lm[1] = [cx - 0.04, cy + 0.14, 0];
  lm[2] = [cx - 0.07, cy + 0.06, 0];
  lm[3] = [cx - 0.11, cy + 0.01, 0];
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
    if (ext[idx] > 0.5) {
      const len = 0.24;
      lm[t - 2] = [mx, my - len * 0.38, 0];
      lm[t - 1] = [mx, my - len * 0.72, 0];
      lm[t] = [mx, my - len, 0];
    } else {
      lm[t - 2] = [mx, my - 0.04, -0.02];
      lm[t - 1] = [mx, my + 0.02, -0.05];
      lm[t] = [mx, my + 0.06, -0.04];
    }
  });

  if (pose === "PINCH") {
    lm[3] = [cx - 0.06, cy - 0.12, 0];
    lm[4] = [cx - 0.04, cy - 0.21, 0];
    lm[6] = [cx - 0.06, cy - 0.11, 0];
    lm[7] = [cx - 0.045, cy - 0.165, 0];
    lm[8] = [cx - 0.035, cy - 0.205, 0];
  } else if (pose === "FIST") {
    lm[4] = [cx - 0.03, cy - 0.03, -0.02];
  } else {
    lm[4] = [cx - 0.17, cy - 0.02, 0];
  }
  return lm;
}
