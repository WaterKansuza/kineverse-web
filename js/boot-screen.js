/**
 * Engineering Blueprint HUD Boot Screen:
 * Pure BootProgressModel (clock-injected, Node-testable) + DOM controller createBootScreen.
 */

export const BOOT_TIPS = Object.freeze([
  {
    id: "mouse",
    badge: "① Chuột & Bàn phím",
    title: "Thao tác trực tiếp trong không gian 3D",
    body: "Chuột phải chọn chi tiết · Giữ chuột trái kéo · R + Chuột phải xoay · S + Cuộn thu phóng · Phím M nhìn từ trên.",
  },
  {
    id: "camera",
    badge: "② Cử chỉ tay (Webcam)",
    title: "Nhận diện 21 khớp tay với Rust WASM",
    body: "Xòe tay kích hoạt · Chỉ 1 ngón chọn · Chụm cái+trỏ nhấc & kéo · 2 ngón đổi công cụ · Nắm tay hủy.",
  },
  {
    id: "voice",
    badge: "③ Giọng nói tiếng Việt (F2)",
    title: "Ra lệnh tự nhiên không cần chạm",
    body: 'Nhấn F2 hoặc bật "Luôn nghe" — ví dụ: "đặt đầu rồng", "phóng to 25%", "xoay 360 độ", "nhìn từ trên xuống".',
  },
  {
    id: "glove",
    badge: "④ Găng tay ESP32",
    title: "Web Serial 115200 baud & Mock sẵn có",
    body: "Kết nối USB ESP32 trực tiếp hoặc bật chế độ Giả lập & 5 thanh trượt ngón tay để trình diễn không cần phần cứng.",
  },
]);

export class BootProgressModel {
  constructor() {
    this.wasmReady = false;
    this.wasmLabel = "Đang khởi tạo...";
    this.unityRaw = 0;
    this.compilingSinceMs = null;
    this.fallbackMode = false;
    this.completed = false;
    this.percent = 0;
    this.tipIndex = 0;
  }

  /** @param {string} backend */
  markWasmReady(backend) {
    this.wasmReady = true;
    this.wasmLabel = backend === "rust-wasm" ? "Rust WASM" : "JS Fallback";
    if (!this.completed) {
      this.percent = Math.max(this.percent, 12);
    }
  }

  /**
   * @param {number} raw
   * @param {number} nowMs
   */
  setUnityProgress(raw, nowMs = Date.now()) {
    if (this.completed || this.fallbackMode) return;
    const clamped = Math.max(0, Math.min(1, Number(raw) || 0));
    this.unityRaw = Math.max(this.unityRaw, clamped);

    const dlFrac = Math.min(1, this.unityRaw / 0.9);
    const base = this.wasmReady ? 12 : 0;
    const mapped = base + dlFrac * (90 - base);
    this.percent = Math.max(this.percent, Math.min(90, mapped));

    if (this.unityRaw >= 0.9 && this.compilingSinceMs == null) {
      this.compilingSinceMs = nowMs;
    }
  }

  /** @param {number} nowMs */
  tickCompile(nowMs = Date.now()) {
    if (this.compilingSinceMs == null || this.completed || this.fallbackMode) {
      return this.percent;
    }
    const elapsedSec = Math.max(0, (nowMs - this.compilingSinceMs) / 1000);
    const creep = 90 + 8 * (1 - Math.exp(-elapsedSec / 3.5));
    this.percent = Math.max(this.percent, Math.min(98, creep));
    return this.percent;
  }

  markFallback() {
    this.fallbackMode = true;
    if (!this.completed) {
      this.percent = Math.max(this.percent, 92);
    }
  }

  markComplete() {
    this.completed = true;
    this.percent = 100;
  }

  nextTip() {
    this.tipIndex = (this.tipIndex + 1) % BOOT_TIPS.length;
    return BOOT_TIPS[this.tipIndex];
  }

  prevTip() {
    this.tipIndex = (this.tipIndex - 1 + BOOT_TIPS.length) % BOOT_TIPS.length;
    return BOOT_TIPS[this.tipIndex];
  }

  /** @param {number} index */
  selectTip(index) {
    const n = BOOT_TIPS.length;
    this.tipIndex = ((Math.trunc(index) % n) + n) % n;
    return BOOT_TIPS[this.tipIndex];
  }

  snapshot() {
    const pct = Math.round(this.percent);
    const isCompiling = this.compilingSinceMs != null && !this.completed && !this.fallbackMode;
    const downloadDone = this.unityRaw >= 0.9 || this.fallbackMode || this.completed;

    const stages = {
      wasm: this.wasmReady || this.completed ? "done" : "active",
      download: downloadDone ? "done" : this.unityRaw > 0 || this.wasmReady ? "active" : "pending",
      compile: this.completed ? "done" : isCompiling || this.fallbackMode ? "active" : "pending",
    };

    let statusText = "Đang khởi tạo lõi cử chỉ & tải mô hình 3D...";
    if (this.completed) {
      statusText = "Sẵn sàng thực hành!";
    } else if (this.fallbackMode) {
      statusText = "Không tải được Unity WebGL — đang khởi chạy Three.js 3D...";
    } else if (isCompiling) {
      statusText = "Đang biên dịch WebAssembly & dựng cảnh Unity URP...";
    } else if (this.unityRaw > 0) {
      const dlPct = Math.round((Math.min(0.9, this.unityRaw) / 0.9) * 100);
      statusText = `Đang tải gói mô hình 3D Cầu Rồng (${dlPct}%)...`;
    } else if (this.wasmReady) {
      statusText = `Đã nạp ${this.wasmLabel} · Đang kết nối gói Unity WebGL...`;
    }

    return {
      percent: pct,
      drawFraction: Math.max(0, Math.min(1, this.percent / 100)),
      isCompiling,
      statusText,
      stages,
      tip: BOOT_TIPS[this.tipIndex],
      tipIndex: this.tipIndex,
    };
  }
}

/**
 * @param {{
 *   frameEl: HTMLElement | null,
 *   screenEl: HTMLElement | null,
 *   tipIntervalMs?: number,
 * }} opts
 */
export function createBootScreen({ frameEl, screenEl, tipIntervalMs = 3500 }) {
  const model = new BootProgressModel();
  if (!screenEl) {
    return {
      model,
      markWasmReady: (b) => model.markWasmReady(b),
      setUnityProgress: (p) => model.setUnityProgress(p),
      markFallback: () => model.markFallback(),
      complete: () => model.markComplete(),
      dispose: () => {},
    };
  }

  const byId = (id) => screenEl.querySelector("#" + id);
  const pctEl = byId("boot-percent");
  const statusEl = byId("boot-status");
  const fillEl = byId("boot-bar-fill");
  const stageEls = {
    wasm: byId("boot-stage-wasm"),
    download: byId("boot-stage-download"),
    compile: byId("boot-stage-compile"),
  };
  const tipBadgeEl = byId("boot-tip-badge");
  const tipTitleEl = byId("boot-tip-title");
  const tipBodyEl = byId("boot-tip-body");
  const tipPrevBtn = byId("boot-tip-prev");
  const tipNextBtn = byId("boot-tip-next");
  const tipDotsEl = byId("boot-tip-dots");

  const wirePaths = [...screenEl.querySelectorAll(".boot-wire-path")].map((el) => {
    let len = 400;
    try {
      if (typeof el.getTotalLength === "function") {
        len = Math.max(1, el.getTotalLength());
      }
    } catch {}
    el.style.strokeDasharray = `${len}`;
    el.style.strokeDashoffset = `${len}`;
    return { el, len };
  });

  const dotButtons = [];
  if (tipDotsEl) {
    tipDotsEl.replaceChildren();
    BOOT_TIPS.forEach((tip, idx) => {
      const dot = document.createElement("button");
      dot.type = "button";
      dot.className = "boot-tip-dot";
      dot.setAttribute("aria-label", tip.badge);
      dot.addEventListener("click", () => {
        model.selectTip(idx);
        resetTipTimer();
        render();
      });
      tipDotsEl.append(dot);
      dotButtons.push(dot);
    });
  }

  function render() {
    const snap = model.snapshot();
    if (pctEl) pctEl.textContent = `${snap.percent}%`;
    if (statusEl) statusEl.textContent = snap.statusText;
    if (fillEl) {
      fillEl.style.width = `${snap.percent}%`;
      fillEl.classList.toggle("is-compiling", snap.isCompiling);
    }

    for (const [key, el] of Object.entries(stageEls)) {
      if (!el) continue;
      const st = snap.stages[key];
      el.dataset.state = st;
      el.classList.toggle("is-done", st === "done");
      el.classList.toggle("is-active", st === "active");
    }

    for (const { el, len } of wirePaths) {
      el.style.strokeDashoffset = `${(len * (1 - snap.drawFraction)).toFixed(1)}`;
    }

    if (tipBadgeEl) tipBadgeEl.textContent = snap.tip.badge;
    if (tipTitleEl) tipTitleEl.textContent = snap.tip.title;
    if (tipBodyEl) tipBodyEl.textContent = snap.tip.body;
    dotButtons.forEach((dot, idx) => dot.classList.toggle("is-active", idx === snap.tipIndex));
  }

  let compileTimer = null;
  let tipTimer = null;
  let fadeTimer = null;
  let hideTimer = null;

  function stopCompileTimer() {
    if (compileTimer != null) {
      clearInterval(compileTimer);
      compileTimer = null;
    }
  }

  function ensureCompileTimer() {
    if (compileTimer != null || model.completed || model.fallbackMode) return;
    compileTimer = setInterval(() => {
      model.tickCompile(Date.now());
      render();
      if (model.completed || model.fallbackMode) stopCompileTimer();
    }, 120);
  }

  function stopTipTimer() {
    if (tipTimer != null) {
      clearInterval(tipTimer);
      tipTimer = null;
    }
  }

  function resetTipTimer() {
    stopTipTimer();
    if (model.completed) return;
    tipTimer = setInterval(() => {
      model.nextTip();
      render();
    }, tipIntervalMs);
  }

  tipPrevBtn?.addEventListener("click", () => {
    model.prevTip();
    resetTipTimer();
    render();
  });
  tipNextBtn?.addEventListener("click", () => {
    model.nextTip();
    resetTipTimer();
    render();
  });

  render();
  resetTipTimer();

  function dispose() {
    stopCompileTimer();
    stopTipTimer();
    if (fadeTimer != null) clearTimeout(fadeTimer);
    if (hideTimer != null) clearTimeout(hideTimer);
    fadeTimer = null;
    hideTimer = null;
  }

  return {
    model,
    markWasmReady(backend) {
      model.markWasmReady(backend);
      render();
    },
    setUnityProgress(p) {
      model.setUnityProgress(p, Date.now());
      if (model.compilingSinceMs != null) ensureCompileTimer();
      render();
    },
    markFallback() {
      stopCompileTimer();
      model.markFallback();
      render();
    },
    complete() {
      stopCompileTimer();
      stopTipTimer();
      model.markComplete();
      render();
      fadeTimer = setTimeout(() => {
        screenEl.classList.add("is-fading");
        hideTimer = setTimeout(() => {
          screenEl.hidden = true;
          frameEl?.classList.remove("is-booting");
          dispose();
        }, 420);
      }, 220);
    },
    dispose,
  };
}
