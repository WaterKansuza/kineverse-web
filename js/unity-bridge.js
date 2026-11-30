/**
 * Unity WebGL Bridge & Fallback Detector:
 * Tự động kiểm tra xem thư mục ./unity-build/Build/ có bản export Unity WebGL hay chưa.
 * - Nếu CÓ: Nạp Unity WebGL và gửi lệnh qua SendMessage("KineverseBridge", "OnWebCommand", json).
 * - Nếu CHƯA: Trả false để ứng dụng dùng Three.js 3D Dragon Bridge Progressive Showcase.
 */

export class UnityHostBridge {
  constructor({ onReady, onState }) {
    this.instance = null;
    this.ready = false;
    this.canvasEl = null;
    this._wasPointerLocked = false;
    this._ignoreNextUnlock = false;
    this._lastSentPtr = null;
    this.onReady = onReady;
    this.onState = onState;

    window.KineverseWebHost = {
      onUnityReady: () => {
        this.ready = true;
        this.onReady?.();
      },
      onUnityState: (jsonStr) => {
        try {
          this.onState?.(JSON.parse(jsonStr));
        } catch {}
      },
    };

    document.addEventListener("pointerlockchange", () => {
      const isLocked = Boolean(this.canvasEl && document.pointerLockElement === this.canvasEl);
      if (this._wasPointerLocked && !isLocked && this.instance && !this._ignoreNextUnlock) {
        this.instance.SendMessage("KineverseBridge", "OnWebPointerLockLost", "");
      }
      this._ignoreNextUnlock = false;
      this._wasPointerLocked = isLocked;
    });
  }

  async tryBoot(canvasEl, onProgress) {
    this.canvasEl = canvasEl;
    try {
      const resp = await fetch("./unity-build/manifest.json", { cache: "no-store" });
      if (!resp.ok) return false;
      const manifest = await resp.json();
      if (!manifest?.loaderUrl || !manifest?.config) return false;

      await loadScript(manifest.loaderUrl);
      if (typeof window.createUnityInstance !== "function") return false;

      this.instance = await window.createUnityInstance(canvasEl, manifest.config, (progress) => {
        onProgress?.(progress);
      });
      this.ready = true;
      return true;
    } catch {
      return false;
    }
  }

  setControlMode(source) {
    if (!this.instance) return;
    if (source !== "mouse" && this.canvasEl && document.pointerLockElement === this.canvasEl) {
      this._ignoreNextUnlock = true;
    }
    this._lastSentPtr = null;
    this.instance.SendMessage("KineverseBridge", "OnWebControlMode", source);
  }

  sendPointer(x, y) {
    if (!this.instance || !this.ready) return;
    if (
      this._lastSentPtr &&
      Math.hypot(x - this._lastSentPtr[0], y - this._lastSentPtr[1]) < 0.0015
    ) {
      return;
    }
    this._lastSentPtr = [x, y];
    this.instance.SendMessage("KineverseBridge", "OnWebPointer", `${x.toFixed(4)},${y.toFixed(4)}`);
  }

  sendCommand(ev) {
    if (!this.instance) return;
    const msg = {
      type: "interaction",
      message_id: "web_" + Date.now(),
      source: ev.source || "camera",
      command: ev.action,
      timestamp: Date.now() / 1000,
      payload: {
        dx: ev.dx || 0,
        dy: ev.dy || 0,
        delta: ev.delta || 0,
        hand: ev.hand || "right",
        gesture: ev.gesture || "",
        position: ev.position || { x: 0.5, y: 0.5, z: 0 },
      },
    };
    this.instance.SendMessage("KineverseBridge", "OnWebCommand", JSON.stringify(msg));
  }
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.onload = resolve;
    s.onerror = reject;
    document.head.appendChild(s);
  });
}
