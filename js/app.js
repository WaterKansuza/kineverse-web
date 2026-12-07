import { bindFullscreen } from "./fullscreen.js";
import { createPartsMouse, extendLeftReach } from "./synthetic-mouse.js";
import { createGestureCore } from "./gesture-core.js";
import { CameraHandController } from "./camera-hand.js";
import { GloveController } from "./glove-serial.js";
import { DragonScene3D } from "./scene-dragon.js";
import { UnityHostBridge } from "./unity-bridge.js";
import { createVoiceControl } from "./voice-control.js";

const $ = (id) => document.getElementById(id);

// Unity WebGL listens to the keyboard on window (capture phase) and cancels keypress,
// so text boxes on the page would get no characters. Registered before Unity boots,
// this stops key events aimed at a text field from reaching Unity at all.
for (const type of ["keydown", "keypress", "keyup"]) {
  window.addEventListener(type, (e) => {
    if (e.target instanceof Element && e.target.closest("input[type=text], textarea")) {
      e.stopImmediatePropagation();
    }
  }, true);
}

const appState = {
  source: "mouse",
  unityActive: false,
  gestureCore: null,
  cameraCtrl: null,
  gloveCtrl: null,
  scene3d: null,
  unityBridge: null,
  partsMouse: null,
  voice: null,
  computeSamplesUs: [],
  snapped: 0,
  total: 6,
};

const GUIDES = {
  mouse: "<strong>Chuột:</strong> Click chọn · Giữ kéo để di chuyển · Shift+Kéo xoay · Cuộn nâng/hạ · Phím M đổi công cụ · R đặt lại.",
  camera: "<strong>Camera AI:</strong> Xòe tay = kích hoạt · Chỉ trỏ = chọn · Chụm cái+trỏ = nhấc & kéo · 2 ngón = đổi Move/Rotate/Scale · Nắm tay = hủy.",
  glove: "<strong>Găng tay ESP32:</strong> Kết nối USB Serial 115200 hoặc dùng giả lập / thanh trượt 5 ngón để thử chọn, nhấc & xoay chi tiết.",
};

const dwellRing = document.createElement("div");
dwellRing.className = "parts-dwell-ring";
dwellRing.hidden = true;
dwellRing.setAttribute("aria-hidden", "true");

let dwellTarget = null;
let dwellStarted = 0;
let dwellFired = false;
let partsKeyPending = false;

const PARTS_BUTTONS = "#parts-toggle:enabled, #parts-list button:enabled";
const DWELL_SLOP = 28; // px: hand jitter tolerance around small buttons
function partsButtonAt(x, y) {
  const hit = document.elementFromPoint(x, y)?.closest(PARTS_BUTTONS);
  if (hit) return hit;
  let best = null;
  let bestD = DWELL_SLOP;
  for (const b of document.querySelectorAll(PARTS_BUTTONS)) {
    if (b.offsetParent === null) continue;
    const r = b.getBoundingClientRect();
    const d = Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom));
    if (d < bestD) {
      best = b;
      bestD = d;
    }
  }
  return best;
}

function updatePartsDwell(pointer, canvasPointer = pointer) {
  if (!appState.unityActive || !appState.partsMouse) {
    dwellRing.hidden = true;
    return false;
  }
  const point = pointer && document.body.classList.contains("unity-expanded")
    ? appState.partsMouse.pointAt(pointer)
    : null;
  const x = point?.x ?? pointer?.[0] * window.innerWidth;
  const y = point?.y ?? pointer?.[1] * window.innerHeight;
  const button = pointer && partsButtonAt(x, y);
  const now = performance.now();
  if (button !== dwellTarget) {
    dwellTarget = button;
    dwellStarted = now;
    dwellFired = false;
  }
  dwellRing.hidden = !pointer;
  if (!pointer) return false;
  dwellRing.classList.toggle("is-dwelling", Boolean(button));
  const progress = button ? Math.min(1, (now - dwellStarted) / 800) : 0;
  const cursor = button ? { x, y } : appState.partsMouse.pointAt(canvasPointer);
  dwellRing.style.left = `${cursor.x}px`;
  dwellRing.style.top = `${cursor.y}px`;
  dwellRing.style.setProperty("--progress", `${progress * 360}deg`);
  if (progress === 1 && !dwellFired) {
    dwellFired = true;
    button.click();
  }
  return Boolean(button);
}

async function toggleUnityParts() {
  if (partsKeyPending || !appState.partsMouse) return;
  partsKeyPending = true;
  appState.partsMouse.toggle();
  $("unity-canvas").focus({ preventScroll: true });
  const key = { key: "p", code: "KeyP", keyCode: 80, which: 80, bubbles: true };
  window.dispatchEvent(new KeyboardEvent("keydown", key));
  await new Promise((resolve) => setTimeout(resolve, 80));
  window.dispatchEvent(new KeyboardEvent("keyup", key));
  partsKeyPending = false;
}

function bindParts() {
  const toggle = $("parts-toggle");
  const list = $("parts-list");
  toggle.onclick = () => {
    list.hidden = !list.hidden;
    toggle.setAttribute("aria-expanded", String(!list.hidden));
    void toggleUnityParts();
  };

  const labels = [
    "Mat cau 1", "Mat cau 2", "Mat cau 3", "Mat cau 4",
    "Tru cau", "Dau rong", "Than rong", "Duoi rong",
  ];
  list.replaceChildren();
  labels.forEach((label, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn";
    button.textContent = `${index + 1}. ${label}`;
    button.onclick = () => {
      appState.unityBridge.instance.SendMessage("Part Tray", "PlaceAtCentre", index);
      appState.voice?.notePlaced(index);
      appState.partsMouse?.close();
      $("unity-canvas").focus({ preventScroll: true });
    };
    list.append(button);
  });
  toggle.disabled = false;
}

function bindVoice() {
  const btn = $("btn-voice");
  const cont = $("btn-voice-cont");
  const panel = $("panel-voice");
  if (!btn || !cont || !panel) return;
  panel.classList.remove("hidden");
  appState.voice = createVoiceControl({
    bridge: appState.unityBridge,
    canvas: $("unity-canvas"),
    getControlMode: () => appState.source,
    onBusyChange: (b) => panel.classList.toggle("busy", b),
    ui: {
      setHeard: (t) => { $("voice-heard").textContent = t; },
      setReply: (t, engine) => { $("voice-reply").textContent = t + (engine === "AI" ? "  (AI)" : ""); },
      setEngine: (t) => { $("voice-engine").textContent = t; },
      setMicActive: (active) => { $("mic-indicator").hidden = !active; },
      setListening: (on, keepOn) => {
        btn.classList.toggle("listening", on);
        btn.textContent = on ? "■ Dừng nghe" : "🎤 Nói (F2)";
        cont.classList.toggle("active", Boolean(on && keepOn));
      },
      speakEnabled: () => $("voice-speak").checked,
    },
  });
  window.kineverseVoice = appState.voice;
  btn.onclick = () => appState.voice.startListening(false);
  cont.onclick = () => appState.voice.startListening(true);
  btn.disabled = false;
  cont.disabled = false;
  $("voice-form").onsubmit = (e) => {
    e.preventDefault();
    const input = $("voice-text");
    const t = input.value;
    input.value = "";
    appState.voice.handle(t);
  };
  window.addEventListener("keydown", (e) => {
    if (e.code === "F2" && e.isTrusted && !e.repeat) {
      e.preventDefault();
      appState.voice.startListening(false);
    }
  }, true);
}

async function init() {
  const unityCanvas = $("unity-canvas");
  const sceneHost = $("scene-host");
  $("unity-frame").append(dwellRing);
  appState.partsMouse = createPartsMouse(unityCanvas);

  bindFullscreen({
    frame: $("unity-frame"),
    canvas: unityCanvas,
    button: $("unity-fullscreen"),
    preview: $("cam-preview"),
    onResize: () => {
      appState.partsMouse?.cancel();
      updatePartsDwell(null);
    },
  });

  appState.gestureCore = await createGestureCore();
  const pillWasm = $("pill-wasm");
  pillWasm.textContent =
    appState.gestureCore.backend === "rust-wasm" ? "Core: Rust WASM" : "Core: JS Fallback";
  pillWasm.classList.toggle("ok", appState.gestureCore.backend === "rust-wasm");

  appState.unityBridge = new UnityHostBridge({
    onReady: () => {
      $("pill-3d").textContent = "3D: Unity WebGL";
      updateStageUi({ id: "environment", status: "ready", progress: 100 });
    },
    onState: (st) => {
      if (st?.kind === "bundle_progress") {
        const [id, pct] = String(st.detail || "").split(":");
        updateStageUi({ id, status: "loading", progress: Number(pct || 0) });
      } else if (st?.kind === "bundle_ready") {
        updateStageUi({ id: st.detail, status: "ready", progress: 100 });
      } else if (st?.kind === "tool_mode") {
        $("hud-tool").textContent = String(st.detail || "MOVE").toUpperCase();
      }
    },
  });

  const hasUnity = await appState.unityBridge.tryBoot(unityCanvas, (p) => {
    $("pill-3d").textContent = `Unity WebGL: ${Math.round(p * 100)}%`;
    updateStageUi({ id: "environment", status: "loading", progress: Math.round(p * 100) });
  });

  if (hasUnity) {
    appState.unityActive = true;
    unityCanvas.classList.remove("hidden");
    sceneHost.classList.add("hidden");
    $("unity-fullscreen").classList.remove("hidden");
    $("overlay-top")?.classList.add("with-fullscreen");
    $("panel-parts")?.classList.remove("hidden");
    $("pill-3d").textContent = "3D: Unity WebGL";
    updateStageUi({ id: "environment", status: "ready", progress: 100 });
    if ($("st-bridge").textContent === "Chờ") $("st-bridge").textContent = "Tích hợp sẵn";
    if ($("st-dragon").textContent === "Chờ") $("st-dragon").textContent = "Tích hợp sẵn";
    bindParts();
    bindVoice();
  } else {
    $("pill-3d").textContent = "3D: Three.js Progressive";
    appState.scene3d = new DragonScene3D(sceneHost, {
      onStageStatus: updateStageUi,
      onProgress: (p) => {
        appState.snapped = p.snapped;
        appState.total = p.total;
        $("pill-progress").textContent = `Lắp ghép: ${p.snapped} / ${p.total}`;
        $("hud-selected").textContent = p.selected || "Chưa chọn";
        $("hud-tool").textContent = p.toolMode;
      },
      onSelectInfo: (info) => {
        $("hud-selected").textContent = info.selected || "Chưa chọn";
        $("hud-tool").textContent = info.toolMode;
      },
    });
  }

  appState.cameraCtrl = new CameraHandController({
    videoEl: $("cam-video"),
    canvasEl: $("cam-preview"),
    gestureCore: appState.gestureCore,
    onStatus: (txt) => ($("cam-status").textContent = txt),
    onResult: (res) => {
      $("cam-gesture").textContent = `${res.gesture} (${Math.round((res.confidence || 0) * 100)}%)`;
      if (typeof res.elapsedUs === "number") {
        appState.computeSamplesUs.push(res.elapsedUs);
        if (appState.computeSamplesUs.length > 60) appState.computeSamplesUs.shift();
        $("cam-us").textContent = `${res.elapsedUs.toFixed(1)} µs`;
      }
      updateHandCursor(res.pointer, res.gesture === "PINCH");
      if (appState.source !== "camera") return;

      if (appState.unityActive) {
        const pointer = res.raw === "NO_HAND" ? null : res.pointer;
        const trayPointer = extendLeftReach(pointer);
        const tray = appState.partsMouse.update(res, trayPointer);
        if (tray.consumed) {
          updatePartsDwell(null);
          if (tray.point) {
            dwellRing.hidden = false;
            dwellRing.classList.add("is-dwelling");
            dwellRing.style.left = `${tray.point.x}px`;
            dwellRing.style.top = `${tray.point.y}px`;
            dwellRing.style.setProperty("--progress", `${tray.progress * 360}deg`);
          }
          return;
        }
        const overParts = updatePartsDwell(pointer, trayPointer);
        if (trayPointer && !overParts) {
          appState.unityBridge.sendPointer(trayPointer[0], trayPointer[1]);
        }
        for (const ev of res.events || []) {
          if (overParts && ev.action !== "RELEASE" && ev.action !== "CANCEL") continue;
          appState.unityBridge.sendCommand({ source: "camera", ...ev });
        }
        return;
      }

      if (res.pointer) {
        dispatchTo3D({
          source: "camera",
          action: "POINTER",
          position: { x: res.pointer[0], y: res.pointer[1], z: res.pointer[2] || 0 },
        });
      }
      for (const ev of res.events || []) {
        dispatchTo3D({ source: "camera", ...ev });
      }
    },
  });

  appState.gloveCtrl = new GloveController({
    onState: (st) => {
      if (st.detail) $("glove-status").textContent = st.detail;
      if (st.gesture) {
        $("glove-gesture").textContent = `${st.gesture} (${Math.round((st.confidence || 0) * 100)}%)`;
      }
    },
    onEvent: (ev) => {
      if (appState.source === "glove") {
        if (ev.position) updateHandCursor([ev.position.x, ev.position.y], ev.action === "GRAB" || ev.action === "MOVE");
        dispatchTo3D(ev);
      }
    },
  });

  bindUiEvents();
}

function updateStageUi(st) {
  const el = $("st-" + st.id);
  if (!el) return;
  if (st.status === "ready") {
    el.textContent = "Sẵn sàng ✓";
    el.className = "done";
  } else {
    el.textContent = `${st.progress ?? 0}%`;
    el.className = "loading";
  }
}

function updateHandCursor(pointer, isGrab) {
  const cursor = $("hand-cursor");
  if (!pointer || appState.source === "mouse" || appState.unityActive) {
    cursor.style.display = "none";
    return;
  }
  cursor.style.display = "block";
  cursor.style.left = `${pointer[0] * 100}%`;
  cursor.style.top = `${pointer[1] * 100}%`;
  cursor.classList.toggle("grab", Boolean(isGrab));
}

function dispatchTo3D(ev) {
  if (appState.unityActive) {
    if (ev.action === "POINTER" && ev.position) {
      appState.unityBridge.sendPointer(ev.position.x, ev.position.y);
      return;
    }
    appState.unityBridge.sendCommand(ev);
    return;
  }
  if (ev.action === "POINTER" && ev.position) {
    appState.scene3d.pointerNorm = { x: ev.position.x, y: ev.position.y };
    return;
  }
  appState.scene3d?.handleAiCommand(ev);
}

function setSource(src) {
  if (src !== "mouse" && src !== "camera" && src !== "glove") return;
  if (appState.source === "camera" && src !== "camera") {
    if (appState.unityActive) {
      appState.unityBridge.sendCommand({ source: "camera", action: "RELEASE" });
    }
    appState.partsMouse?.cancel();
    appState.cameraCtrl?.stop();
    updatePartsDwell(null);
    $("cam-status").textContent = "Đã tắt camera";
  }
  appState.source = src;
  document.body.classList.toggle("unity-camera-mode", src === "camera");
  document.querySelectorAll(".mode-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.source === src);
  });
  $("panel-mouse").classList.toggle("hidden", src !== "mouse");
  $("panel-camera").classList.toggle("hidden", src !== "camera");
  $("panel-glove").classList.toggle("hidden", src !== "glove");
  $("guide-bar").innerHTML = GUIDES[src];

  if (src !== "camera") updateHandCursor(null, false);
  if (appState.unityActive) appState.unityBridge.setControlMode(src);
  else appState.scene3d?.setControlSource(src);
}

function bindUiEvents() {
  document.querySelectorAll(".mode-btn").forEach((b) => {
    b.addEventListener("click", () => setSource(b.dataset.source));
  });

  document.querySelectorAll(".tool-btn").forEach((b) => {
    b.addEventListener("click", () => {
      document.querySelectorAll(".tool-btn").forEach((x) => x.classList.remove("primary"));
      b.classList.add("primary");
      appState.scene3d?.setToolMode(b.dataset.tool);
    });
  });

  $("btn-reset").addEventListener("click", () => {
    if (appState.unityActive) appState.unityBridge.sendCommand({ source: appState.source, action: "RESET" });
    else appState.scene3d?.resetAssembly();
  });

  $("btn-reload-stages").addEventListener("click", () => {
    appState.scene3d?.reloadProgressive();
  });

  $("btn-cam-start").addEventListener("click", async () => {
    if (!appState.cameraCtrl) return;
    setSource("camera");
    $("btn-cam-start").disabled = true;
    try {
      await appState.cameraCtrl.startWebcam();
      if (appState.source !== "camera") appState.cameraCtrl.stop();
    } catch (err) {
      setSource("mouse");
      $("cam-status").textContent = "Lỗi camera: " + err.message;
    } finally {
      $("btn-cam-start").disabled = false;
    }
  });
  $("btn-cam-demo").addEventListener("click", () => {
    if (!appState.cameraCtrl) return;
    setSource("camera");
    appState.cameraCtrl.startSyntheticDemo();
  });
  $("btn-cam-stop").addEventListener("click", () => {
    appState.cameraCtrl?.stop();
    appState.partsMouse?.cancel();
    updatePartsDwell(null);
    $("cam-status").textContent = "Đã dừng";
    updateHandCursor(null, false);
  });

  $("btn-glove-serial").addEventListener("click", async () => {
    setSource("glove");
    try {
      await appState.gloveCtrl.connectSerial();
    } catch (err) {
      $("glove-status").textContent = err.message;
    }
  });
  $("btn-glove-mock").addEventListener("click", () => {
    setSource("glove");
    appState.gloveCtrl.startMockAuto();
  });
  $("btn-glove-cal").addEventListener("click", () => {
    appState.gloveCtrl.startCalibration(5);
  });

  const sliders = [...document.querySelectorAll(".f-slider")];
  sliders.forEach((sl) => {
    sl.addEventListener("input", () => {
      sl.nextElementSibling.textContent = `${sl.value}%`;
      appState.gloveCtrl.stopMock();
      appState.gloveCtrl.applyManualCurls(sliders.map((s) => Number(s.value) / 100));
    });
  });

  document.querySelectorAll(".preset-glove").forEach((btn) => {
    btn.addEventListener("click", () => {
      setSource("glove");
      appState.gloveCtrl.stopMock();
      const vals = btn.dataset.curls.split(",").map(Number);
      sliders.forEach((s, i) => {
        s.value = vals[i];
        s.nextElementSibling.textContent = `${vals[i]}%`;
      });
      appState.gloveCtrl.applyManualCurls(vals.map((v) => v / 100));
    });
  });

  $("btn-export").addEventListener("click", async () => {
    const meanUs =
      appState.computeSamplesUs.length > 0
        ? appState.computeSamplesUs.reduce((a, b) => a + b, 0) / appState.computeSamplesUs.length
        : 0;
    const payload = {
      source: appState.source,
      engine: appState.gestureCore?.backend || "unknown",
      completedSteps: appState.snapped,
      totalSteps: appState.total,
      meanComputeUs: +meanUs.toFixed(2),
      exportedAt: new Date().toISOString(),
    };
    try {
      await fetch("./api/experiment", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
    } catch {}
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `kineverse-demo-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  window.addEventListener("keydown", (e) => {
    if (appState.unityActive && !e.repeat && e.isTrusted && e.code === "KeyP" && !e.target?.closest?.("input, textarea")) {
      appState.partsMouse?.toggle();
    }
    if (e.ctrlKey && e.altKey && e.code === "KeyM") {
      e.preventDefault();
      setSource("mouse");
    }
  }, true);

  window.addEventListener("keydown", (e) => {
    if (e.target.tagName === "INPUT") return;
    if (e.key === "1") setSource("mouse");
    else if (e.key === "2") setSource("camera");
    else if (e.key === "3") setSource("glove");
  });
}

init();
