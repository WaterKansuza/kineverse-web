/**
 * Thin DOM event binder for SpaceMotion 3D Virtual Lab.
 * Delegates orchestration to LabController, 3D ops to SceneHost, and voice to createVoiceSession.
 */
import { bindFullscreen } from "./fullscreen.js";
import { createGestureCore } from "./gesture-core.js";
import { CameraHandController } from "./camera-hand.js";
import { readStoredCameraSensitivity, writeStoredCameraSensitivity } from "./camera-mapping.js";
import { SpringCursor2D } from "./motion-smoother.js";
import { GloveController } from "./glove-serial.js";
import { DragonScene3D } from "./scene-dragon.js";
import { UnityHostBridge } from "./unity-bridge.js";
import { UnitySceneHost } from "./unity-scene-host.js";
import { ThreeSceneHost } from "./three-scene-host.js";
import { PARTS } from "./parts-catalog.js";
import { createVoiceSession } from "./voice-control.js";
import { createVoiceEarcon } from "./voice-earcon.js";
import { createVoiceHud, getFollowupSuggestions } from "./voice-hud.js";
import { LabController } from "./lab-controller.js";
import { createBootScreen } from "./boot-screen.js";
import { bindControlsPanel } from "./controls-panel.js";
import { bindThemeToggle } from "./theme.js";
import {
  SceneHostSwitcher,
  readStoredEngine,
  writeStoredEngine,
  readStoredThreeEnv,
  writeStoredThreeEnv,
} from "./scene-switcher.js";

const $ = (id) => document.getElementById(id);

// Unity WebGL listens to keyboard events on window in capture phase and cancels keypresses,
// starving page text inputs. Register before Unity boots.
for (const type of ["keydown", "keypress", "keyup"]) {
  window.addEventListener(
    type,
    (e) => {
      if (e.target instanceof Element && e.target.closest("input[type=text], textarea")) {
        e.stopImmediatePropagation();
      }
    },
    true
  );
}

const GUIDES = Object.freeze({
  mouse:
    "<strong>Chuột:</strong> Click chọn · Giữ kéo để di chuyển · Shift+Kéo xoay · Cuộn nâng/hạ · Phím M đổi công cụ · R đặt lại.",
  camera:
    "<strong>Camera AI:</strong> Xòe tay = kích hoạt · Chỉ trỏ = chọn · Chụm 1 tay = nhấc & kéo · Chụm 2 tay = Zoom / Xoay vô lăng (khóa trục) · 2 ngón = đổi Move/Rotate/Scale · Nắm tay = hủy.",
  glove:
    "<strong>Găng tay ESP32:</strong> Kết nối USB Serial 115200 hoặc dùng giả lập / thanh trượt 5 ngón để thử chọn, nhấc & xoay chi tiết.",
});

const PARTS_BUTTONS = "#parts-toggle:enabled, #parts-list button:enabled";
const DWELL_SLOP = 28;

const dwellRing = document.createElement("div");
dwellRing.className = "parts-dwell-ring";
dwellRing.hidden = true;
dwellRing.setAttribute("aria-hidden", "true");

let dwellTarget = null;
let dwellStarted = 0;
let dwellFired = false;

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

function showDwellRing(x, y, progress, isDwelling) {
  dwellRing.hidden = false;
  dwellRing.classList.toggle("is-dwelling", Boolean(isDwelling));
  dwellRing.style.left = `${x}px`;
  dwellRing.style.top = `${y}px`;
  dwellRing.style.setProperty("--progress", `${progress * 360}deg`);
}

function updatePartsDwell(sceneHost, pointer, canvasPointer = pointer) {
  if (!sceneHost.capabilities.partsTray || !pointer) {
    dwellRing.hidden = true;
    return false;
  }
  const expandedPt = document.body.classList.contains("unity-expanded") ? sceneHost.pointAt(pointer) : null;
  const x = expandedPt?.x ?? pointer[0] * window.innerWidth;
  const y = expandedPt?.y ?? pointer[1] * window.innerHeight;
  const button = partsButtonAt(x, y);
  const now = performance.now();
  if (button !== dwellTarget) {
    dwellTarget = button;
    dwellStarted = now;
    dwellFired = false;
  }
  const progress = button ? Math.min(1, (now - dwellStarted) / 800) : 0;
  const cursor = button ? { x, y } : sceneHost.pointAt(canvasPointer) ?? { x, y };
  showDwellRing(cursor.x, cursor.y, progress, Boolean(button));
  if (progress === 1 && !dwellFired) {
    dwellFired = true;
    button.click();
  }
  return Boolean(button);
}

let stagesUserToggled = false;

function setStagesCollapsed(collapsed) {
  const card = $("stages-card");
  const toggle = $("stages-toggle");
  if (!card || !toggle) return;
  card.classList.toggle("is-collapsed", collapsed);
  toggle.setAttribute("aria-expanded", String(!collapsed));
}

function updateStageUi(st) {
  const el = $("st-" + st.id);
  if (!el) return;
  if (st.status === "ready") {
    el.textContent = "Sẵn sàng";
    el.className = "done";
  } else {
    el.textContent = `${st.progress ?? 0}%`;
    el.className = "loading";
  }
  const ids = ["environment", "bridge", "dragon"];
  const readyCount = ids.filter((id) => {
    const node = $("st-" + id);
    return node && (node.className === "done" || node.textContent === "Tích hợp sẵn");
  }).length;
  const summaryEl = $("stages-summary");
  if (summaryEl) {
    summaryEl.textContent = readyCount === 3 ? "3D Sẵn sàng · 3/3" : `Progressive 3D Loader (${readyCount}/3)`;
  }
  if (readyCount === 3 && !stagesUserToggled) {
    setStagesCollapsed(true);
  }
}

const cursorSpring = new SpringCursor2D({ smoothTime: 0.042 });
let cursorRafId = 0;
let cursorIsGrab = false;

function renderHandCursorAt(nx, ny, isGrab) {
  const cursor = $("hand-cursor");
  const host = cursor.parentElement;
  const w = host?.clientWidth || window.innerWidth;
  const h = host?.clientHeight || window.innerHeight;
  const px = nx * w;
  const py = ny * h;
  const scale = isGrab ? 0.84 : 1;
  cursor.style.display = "block";
  cursor.style.transform = `translate3d(${px.toFixed(2)}px, ${py.toFixed(2)}px, 0) translate(-50%, -50%) scale(${scale})`;
  cursor.classList.toggle("grab", Boolean(isGrab));
}

function stopCursorSpringLoop() {
  if (cursorRafId) {
    cancelAnimationFrame(cursorRafId);
    cursorRafId = 0;
  }
}

function startCursorSpringLoop() {
  if (cursorRafId) return;
  const tick = (nowMs) => {
    const pos = cursorSpring.step(nowMs / 1000);
    if (!pos) {
      cursorRafId = 0;
      return;
    }
    renderHandCursorAt(pos[0], pos[1], cursorIsGrab);
    cursorRafId = requestAnimationFrame(tick);
  };
  cursorRafId = requestAnimationFrame(tick);
}

function updateHandCursor(controller, sceneHost, pointer, isGrab, velocity = null) {
  const cursor = $("hand-cursor");
  if (!pointer || controller.source === "mouse" || sceneHost.capabilities.partsTray) {
    cursorSpring.reset();
    stopCursorSpringLoop();
    cursor.style.display = "none";
    return;
  }
  cursorIsGrab = Boolean(isGrab);
  if (controller.source === "camera") {
    cursorSpring.setTarget(
      pointer[0],
      pointer[1],
      velocity?.[0] || 0,
      velocity?.[1] || 0,
      performance.now() / 1000
    );
    startCursorSpringLoop();
    return;
  }
  stopCursorSpringLoop();
  renderHandCursorAt(pointer[0], pointer[1], cursorIsGrab);
}

function bindPartsTray(controller) {
  const toggle = $("parts-toggle");
  const list = $("parts-list");
  toggle.onclick = () => {
    list.hidden = !list.hidden;
    toggle.setAttribute("aria-expanded", String(!list.hidden));
    void controller.togglePartsTray();
  };
  list.replaceChildren();
  for (const part of PARTS) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn";
    button.textContent = `${part.index + 1}. ${part.label}`;
    button.onclick = () => controller.placePart(part.index);
    list.append(button);
  }
  toggle.disabled = false;
}

const QUICK_COMMANDS = Object.freeze({
  en: [
    "Place dragon head",
    "Scale up dragon head",
    "Rotate 360 degrees",
    "Move left",
    "Top view",
    "Frame all",
    "Reset size",
    "Open parts",
  ],
  vi: [
    "Đặt đầu rồng",
    "Phóng to đầu rồng",
    "Xoay 360 độ",
    "Di chuyển sang trái",
    "Nhìn từ trên xuống",
    "Căn khung",
    "Về kích thước ban đầu",
    "Mở khay",
  ],
});

function bindVoice(controller, sceneHost) {
  const btn = $("btn-voice");
  const cont = $("btn-voice-cont");
  const sttBtn = $("btn-voice-stt");
  const listenLangBtn = $("btn-voice-listen-lang");
  const replyLangBtn = $("btn-voice-reply-lang");
  const quickCmdsEl = $("voice-quick-cmds");
  const voiceInput = $("voice-text");
  const voiceHint = $("voice-hint");
  const panel = $("panel-voice");
  if (!btn || !cont || !panel) return null;
  panel.classList.remove("hidden");

  const syncSttBtn = (backend) => {
    if (!sttBtn) return;
    sttBtn.textContent = backend === "whisper" ? "STT: Whisper" : "STT: Web Speech";
    sttBtn.classList.toggle("active", backend === "whisper");
  };

  let voice = null;
  const earcon = createVoiceEarcon({
    enabledFn: () => $("voice-speak")?.checked !== false,
  });
  const voiceHud = createVoiceHud({
    rootEl: $("voice-hud"),
    statusEl: $("voice-hud-status"),
    textEl: $("voice-hud-text"),
    barsEl: $("voice-hud-bars"),
    chipsEl: $("voice-hud-chips"),
    onChipClick: (cmd) => void voice?.handle(cmd),
  });

  const handleVoiceState = (st) => {
    const lang = st?.replyLang || voice?.replyLang || "en";
    const listen = st?.listenLang || voice?.listenLang || "en";
    if (!st || st.state === "idle") {
      voiceHud.hide();
      return;
    }
    if (st.state === "listening") {
      const label = st.continuous && !st.speaking
        ? (lang === "en"
            ? `Always listening (${listen.toUpperCase()}) — speak next…`
            : `Luôn nghe (${listen.toUpperCase()}) — nói lệnh tiếp…`)
        : (lang === "en"
            ? `Listening (${listen.toUpperCase()})…`
            : `Đang nghe (${listen.toUpperCase()})…`);
      const suggestions = st.speaking
        ? []
        : getFollowupSuggestions({
            actions: st.lastActions || [],
            listenLang: listen,
            hasPlaced: Boolean(st.hasPlaced),
          });
      voiceHud.setState("listening", {
        label,
        text: st.ready === false ? (lang === "en" ? "Initializing speech engine…" : "Đang khởi tạo bộ nhận giọng nói…") : "",
        suggestions,
        persistent: true,
      });
      return;
    }
    if (st.state === "interim") {
      voiceHud.setState("interim", {
        label: lang === "en" ? "Hearing…" : "Đang nhận…",
        text: st.text || "",
        persistent: true,
      });
      return;
    }
    if (st.state === "transcribing") {
      voiceHud.setState("transcribing", {
        label: lang === "en" ? "Transcribing speech…" : "Đang giải mã giọng nói…",
        text: st.text || "",
        persistent: true,
      });
      return;
    }
    if (st.state === "executing") {
      voiceHud.setState("executing", {
        label: lang === "en" ? "Executing…" : "Đang thực hiện…",
        text: st.reply || st.text || "",
        persistent: true,
      });
      return;
    }
    if (st.state === "done") {
      voiceHud.setState("done", {
        label: lang === "en" ? "Done" : "Đã thực hiện",
        text: st.reply || "",
        suggestions: getFollowupSuggestions({
          actions: st.actions || [],
          listenLang: listen,
          hasPlaced: Boolean(st.hasPlaced),
        }),
        persistent: Boolean(st.continuous),
      });
      return;
    }
    if (st.state === "error") {
      voiceHud.setState("error", {
        label: lang === "en" ? "Couldn't run" : "Chưa thực hiện được",
        text: st.reply || "",
        suggestions: getFollowupSuggestions({
          error: true,
          listenLang: listen,
          hasPlaced: Boolean(st.hasPlaced),
        }),
        persistent: Boolean(st.continuous),
      });
    }
  };

  const syncLangUi = ({ listenLang, replyLang }) => {
    if (listenLangBtn) {
      listenLangBtn.textContent = listenLang === "en" ? "Nghe: EN" : "Nghe: VI";
      listenLangBtn.classList.toggle("active", listenLang === "en");
    }
    if (replyLangBtn) {
      replyLangBtn.textContent = replyLang === "en" ? "Trả lời: EN" : "Trả lời: VI";
      replyLangBtn.classList.toggle("active", replyLang === "en");
    }
    if (voiceInput) {
      voiceInput.placeholder =
        listenLang === "en"
          ? "e.g. scale up dragon head"
          : "hoặc gõ lệnh, vd: phóng to đầu rồng";
    }
    if (voiceHint) {
      voiceHint.textContent =
        listenLang === "en"
          ? 'Examples: “place dragon head”, “scale up dragon head”, “rotate 360 degrees”, “move left”, “top view”, “frame all”.'
          : 'Ví dụ: “đặt đầu rồng”, “phóng to đầu rồng”, “thu nhỏ một chút”, “xoay 360 độ”, “di chuyển thân rồng sang trái”, “cho đuôi rồng chạy qua chạy lại”, “về kích thước ban đầu”, “nhìn từ trên xuống”.';
    }
    if (quickCmdsEl) {
      const cmds = QUICK_COMMANDS[listenLang] || QUICK_COMMANDS.en;
      quickCmdsEl.replaceChildren();
      for (const cmd of cmds) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "voice-chip";
        chip.textContent = cmd;
        chip.onclick = () => void voice?.handle(cmd);
        quickCmdsEl.append(chip);
      }
    }
  };

  voice = createVoiceSession({
    sceneHost,
    defaultListenLang: "en",
    defaultReplyLang: "en",
    getControlMode: () => controller.source,
    earcon,
    onVoiceState: handleVoiceState,
    onAudioLevel: (lvl) => voiceHud.setLevel(lvl),
    onBackendChange: syncSttBtn,
    onLangChange: syncLangUi,
    onBusyChange: (b) => {
      panel.classList.toggle("busy", b);
      controller.setVoiceBusy(b);
    },
    ui: {
      setHeard: (t, meta) => {
        const heardEl = $("voice-heard");
        heardEl.textContent = t;
        heardEl.classList.toggle("is-interim", Boolean(meta?.interim));
      },
      setReply: (t, engine) => { $("voice-reply").textContent = t + (engine === "AI" ? "  (AI)" : ""); },
      setEngine: (t) => { $("voice-engine").textContent = t; },
      setMicActive: (active) => { $("mic-indicator").hidden = !active; },
      setListening: (on, keepOn) => {
        const singleOn = Boolean(on && !keepOn);
        const contOn = Boolean(on && keepOn);
        btn.classList.toggle("listening", singleOn);
        const btnLabel = btn.querySelector(".btn-label");
        const singleText = singleOn ? "Dừng nghe" : "Nói (F2)";
        if (btnLabel) btnLabel.textContent = singleText;
        else btn.textContent = singleText;

        cont.classList.toggle("listening", contOn);
        cont.classList.toggle("active", contOn);
        const contLabel = cont.querySelector(".btn-label");
        const contText = contOn ? "Dừng luôn nghe" : "Luôn nghe";
        if (contLabel) contLabel.textContent = contText;
        else cont.textContent = contText;
      },
      speakEnabled: () => $("voice-speak").checked,
    },
  });

  syncSttBtn(voice.sttBackend);
  syncLangUi({ listenLang: voice.listenLang, replyLang: voice.replyLang });
  if (sttBtn) {
    sttBtn.disabled = !voice.supported;
    sttBtn.onclick = () => {
      const next = voice.sttBackend === "whisper" ? "webspeech" : "whisper";
      voice.setSttBackend(next);
    };
  }
  if (listenLangBtn) {
    listenLangBtn.onclick = () => {
      voice.setListenLang(voice.listenLang === "en" ? "vi" : "en");
    };
  }
  if (replyLangBtn) {
    replyLangBtn.onclick = () => {
      voice.setReplyLang(voice.replyLang === "en" ? "vi" : "en");
    };
  }

  window.spaceMotionVoice = voice;
  btn.onclick = () => voice.startListening(false);
  cont.onclick = () => voice.startListening(true);
  btn.disabled = false;
  cont.disabled = false;

  $("voice-form").onsubmit = (e) => {
    e.preventDefault();
    const input = $("voice-text");
    const t = input.value;
    input.value = "";
    void voice.handle(t);
  };
  window.addEventListener("keydown", (e) => {
    if (e.code === "F2" && e.isTrusted && !e.repeat) {
      e.preventDefault();
      voice.startListening(false);
    }
  }, true);
  return voice;
}

function bindControlsPopup() {
  bindControlsPanel({
    toggleBtn: $("controls-toggle"),
    closeBtn: $("controls-close"),
    pinBtn: $("controls-pin"),
    popupEl: $("controls-popup"),
    onLayoutChange: () => window.dispatchEvent(new Event("resize")),
  });
}

function syncSourceUi(src) {
  document.body.classList.toggle("unity-camera-mode", src === "camera");
  document.querySelectorAll(".mode-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.source === src);
  });
  $("panel-mouse").classList.toggle("hidden", src !== "mouse");
  $("panel-camera").classList.toggle("hidden", src !== "camera");
  $("panel-glove").classList.toggle("hidden", src !== "glove");
  $("guide-bar").innerHTML = GUIDES[src];
  if (src !== "camera") $("cam-status").textContent = "Đã tắt camera";
}

async function init() {
  const unityCanvas = $("unity-canvas");
  const sceneHostEl = $("scene-host");
  $("unity-frame").append(dwellRing);

  let controller = null;
  let partsTrayBound = false;
  let unityHost = null;
  let unityBooted = false;
  let threeHost = null;
  let currentThreeEnv = readStoredThreeEnv(window.localStorage);
  const preferredEngine = readStoredEngine(window.localStorage);

  const switcher = new SceneHostSwitcher({ initialHost: null });
  const themeCtrl = bindThemeToggle({
    toggleBtn: $("btn-theme"),
    onChange: (nextTheme) => switcher.setTheme(nextTheme),
  });

  const stagesToggleBtn = $("stages-toggle");
  if (stagesToggleBtn) {
    stagesToggleBtn.addEventListener("click", () => {
      stagesUserToggled = true;
      const card = $("stages-card");
      setStagesCollapsed(!card?.classList.contains("is-collapsed"));
    });
  }

  const bootScreen = createBootScreen({
    frameEl: $("unity-frame"),
    screenEl: $("boot-screen"),
  });

  const ensureThreeHost = () => {
    if (threeHost) return threeHost;
    const scene3d = new DragonScene3D(sceneHostEl, {
      theme: themeCtrl.theme,
      environment: currentThreeEnv,
      onStageStatus: updateStageUi,
      onProgress: (p) => {
        controller?.updateProgress(p);
        $("pill-progress").textContent = `Lắp ghép: ${p.snapped} / ${p.total}`;
        $("hud-selected").textContent = p.selected || "Chưa chọn";
        $("hud-tool").textContent = p.toolMode;
      },
      onSelectInfo: (info) => {
        $("hud-selected").textContent = info.selected || "Chưa chọn";
        $("hud-tool").textContent = info.toolMode;
      },
    });
    threeHost = new ThreeSceneHost(scene3d, sceneHostEl);
    return threeHost;
  };

  const ensureUnityHost = async (onProgress) => {
    if (unityHost && unityBooted) return true;
    const unityBridge = new UnityHostBridge({
      onReady: () => {
        if (switcher.kind === "unity") {
          $("pill-3d").textContent = "3D: Unity WebGL";
        }
        updateStageUi({ id: "environment", status: "ready", progress: 100 });
      },
      onState: (st) => {
        if (switcher.kind !== "unity") return;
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
    unityHost = new UnitySceneHost({ bridge: unityBridge, canvasEl: unityCanvas });
    unityBooted = await unityHost.boot((p) => {
      onProgress?.(p);
      $("pill-3d").textContent = `Unity WebGL: ${Math.round(p * 100)}%`;
      updateStageUi({ id: "environment", status: "loading", progress: Math.round(p * 100) });
    });
    if (unityBooted) {
      if ($("st-bridge").textContent === "Chờ") {
        $("st-bridge").textContent = "Tích hợp sẵn";
        $("st-bridge").className = "done";
      }
      if ($("st-dragon").textContent === "Chờ") {
        $("st-dragon").textContent = "Tích hợp sẵn";
        $("st-dragon").className = "done";
      }
      updateStageUi({ id: "environment", status: "ready", progress: 100 });
      return true;
    }
    unityHost = null;
    return false;
  };

  let initialEngineNote = "";
  const gesturePromise = createGestureCore().then((core) => {
    const pillWasm = $("pill-wasm");
    pillWasm.textContent = core.backend === "rust-wasm" ? "Core: Rust WASM" : "Core: JS Fallback";
    pillWasm.classList.toggle("ok", core.backend === "rust-wasm");
    bootScreen.markWasmReady(core.backend);
    return core;
  });

  const sceneHostPromise = (async () => {
    if (preferredEngine === "three") {
      bootScreen?.markFallback();
      const host = ensureThreeHost();
      switcher.setHost(host);
      return switcher;
    }
    const ok = await ensureUnityHost((p) => bootScreen?.setUnityProgress(p));
    if (ok) {
      switcher.setHost(unityHost);
      return switcher;
    }
    bootScreen?.markFallback();
    initialEngineNote = "Unity WebGL chưa tải được (kiểm tra header .br hoặc Vercel) — đang chạy Three.js.";
    switcher.setHost(ensureThreeHost());
    return switcher;
  })();

  const [gestureCore, sceneHost] = await Promise.all([gesturePromise, sceneHostPromise]);
  const initialCamSens = readStoredCameraSensitivity(window.localStorage);

  const cameraCtrl = new CameraHandController({
    videoEl: $("cam-video"),
    canvasEl: $("cam-preview"),
    gestureCore,
    sensitivity: initialCamSens,
    onStatus: (txt) => ($("cam-status").textContent = txt),
    onResult: (res) => {
      const lockSuffix =
        res.two_hand && res.axis_lock && res.axis_lock !== "NONE" ? ` · ${res.axis_lock}` : "";
      $("cam-gesture").textContent = `${res.gesture} (${Math.round((res.confidence || 0) * 100)}%)${lockSuffix}`;
      if (typeof res.elapsedUs === "number") {
        $("cam-us").textContent = `${res.elapsedUs.toFixed(1)} µs`;
      }
      const isGrabVisual =
        res.gesture === "PINCH" ||
        res.gesture === "TWO_HAND_ZOOM" ||
        res.gesture === "TWO_HAND_ROTATE" ||
        res.gesture === "TWO_HAND_PINCH";
      updateHandCursor(controller, sceneHost, res.pointer, isGrabVisual, res.velocity);
      controller.handleCameraResult(res, {
        onTrayConsumed: (tray) => {
          updatePartsDwell(sceneHost, null);
          if (tray.point) showDwellRing(tray.point.x, tray.point.y, tray.progress, true);
        },
        checkDwell: (rawPtr, hostPtr) => updatePartsDwell(sceneHost, rawPtr, hostPtr),
      });
    },
  });

  const gloveCtrl = new GloveController({
    onState: (st) => {
      if (st.detail) $("glove-status").textContent = st.detail;
      if (st.gesture) {
        $("glove-gesture").textContent = `${st.gesture} (${Math.round((st.confidence || 0) * 100)}%)`;
      }
    },
    onEvent: (ev) => {
      if (controller.handleGloveEvent(ev) && ev.position) {
        updateHandCursor(controller, sceneHost, [ev.position.x, ev.position.y], ev.action === "GRAB" || ev.action === "MOVE");
      }
    },
  });

  controller = new LabController({
    sceneHost,
    cameraCtrl,
    gloveCtrl,
    onUiUpdate: ({ source }) => {
      if (source) {
        syncSourceUi(source);
        if (source !== "camera") {
          updatePartsDwell(sceneHost, null);
          updateHandCursor(controller, sceneHost, null, false);
        }
      }
    },
  });

  function syncEngineUi(kind, noteText = "") {
    const isUnity = kind === "unity";
    unityCanvas.classList.toggle("hidden", !isUnity);
    sceneHostEl.classList.toggle("hidden", isUnity);
    $("pill-3d").textContent = isUnity ? "3D: Unity WebGL" : "3D: Three.js Progressive";
    $("unity-fullscreen").classList.toggle("hidden", !sceneHost.capabilities.fullscreen);
    $("overlay-top")?.classList.toggle("with-fullscreen", sceneHost.capabilities.fullscreen);
    $("panel-parts")?.classList.toggle("hidden", !sceneHost.capabilities.partsTray);
    $("btn-reload-stages")?.classList.toggle("hidden", !sceneHost.capabilities.progressiveReload);

    $("btn-engine-unity")?.classList.toggle("active", isUnity);
    $("btn-engine-three")?.classList.toggle("active", !isUnity);
    $("three-env-picker")?.classList.toggle("hidden", isUnity);
    document.querySelectorAll(".env-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.env === currentThreeEnv);
    });

    const noteEl = $("engine-note");
    if (noteEl) {
      noteEl.textContent =
        noteText ||
        (isUnity
          ? "Đang chạy Unity WebGL thực tế."
          : "Đang chạy Three.js (đã tắt Unity để thử bối cảnh & ánh sáng).");
    }

    if (sceneHost.capabilities.partsTray && !partsTrayBound) {
      bindPartsTray(controller);
      partsTrayBound = true;
    }
  }

  syncEngineUi(sceneHost.kind, initialEngineNote);

  $("btn-engine-three")?.addEventListener("click", () => {
    if (document.body.classList.contains("unity-expanded")) {
      $("unity-fullscreen")?.click?.();
    }
    const host = ensureThreeHost();
    switcher.setHost(host);
    switcher.setTheme(themeCtrl.theme);
    switcher.setEnvironment(currentThreeEnv);
    switcher.setControlSource(controller.source);
    writeStoredEngine(window.localStorage, "three");
    syncEngineUi("three");
  });

  $("btn-engine-unity")?.addEventListener("click", async () => {
    if (switcher.kind === "unity") return;
    const btnUnity = $("btn-engine-unity");
    const noteEl = $("engine-note");
    if (btnUnity) btnUnity.disabled = true;
    if (noteEl) noteEl.textContent = "Đang khởi tạo Unity WebGL…";
    try {
      const ok = await ensureUnityHost();
      if (ok && unityHost) {
        switcher.setHost(unityHost);
        switcher.setControlSource(controller.source);
        writeStoredEngine(window.localStorage, "unity");
        syncEngineUi("unity");
      } else {
        syncEngineUi(switcher.kind, "Không tải được Unity WebGL trên server này (cần header .br / Vercel).");
      }
    } finally {
      if (btnUnity) btnUnity.disabled = false;
    }
  });

  document.querySelectorAll(".env-btn").forEach((b) => {
    b.addEventListener("click", () => {
      const envId = b.dataset.env;
      if (!envId) return;
      currentThreeEnv = envId;
      writeStoredThreeEnv(window.localStorage, envId);
      switcher.setEnvironment(envId);
      document.querySelectorAll(".env-btn").forEach((x) => {
        x.classList.toggle("active", x.dataset.env === envId);
      });
    });
  });

  bindFullscreen({
    frame: $("unity-frame"),
    canvas: unityCanvas,
    button: $("unity-fullscreen"),
    preview: $("cam-preview"),
    onResize: () => {
      controller.cancelTransientInput();
      updatePartsDwell(sceneHost, null);
    },
  });

  const voice = bindVoice(controller, sceneHost);
  bindControlsPopup();
  bootScreen.complete();
  if (voice?.sttBackend === "whisper") {
    voice.prewarmWhisper?.();
  }

  document.querySelectorAll(".mode-btn").forEach((b) => {
    b.addEventListener("click", () => controller.setSource(b.dataset.source));
  });
  document.querySelectorAll(".tool-btn").forEach((b) => {
    b.addEventListener("click", () => {
      document.querySelectorAll(".tool-btn").forEach((x) => x.classList.remove("primary"));
      b.classList.add("primary");
      controller.setToolMode(b.dataset.tool);
    });
  });

  $("btn-reset").addEventListener("click", () => controller.reset());
  $("btn-reload-stages").addEventListener("click", () => controller.reloadStages());

  $("btn-cam-start").addEventListener("click", async () => {
    controller.setSource("camera");
    $("btn-cam-start").disabled = true;
    try {
      await cameraCtrl.startWebcam();
      if (controller.source !== "camera") cameraCtrl.stop();
    } catch (err) {
      controller.setSource("mouse");
      $("cam-status").textContent = "Lỗi camera: " + err.message;
    } finally {
      $("btn-cam-start").disabled = false;
    }
  });
  $("btn-cam-demo").addEventListener("click", () => {
    controller.setSource("camera");
    cameraCtrl.startSyntheticDemo();
  });
  $("btn-cam-stop").addEventListener("click", () => {
    cameraCtrl.stop();
    controller.cancelTransientInput();
    updatePartsDwell(sceneHost, null);
    $("cam-status").textContent = "Đã dừng";
    updateHandCursor(controller, sceneHost, null, false);
  });

  const camSensSlider = $("cam-sensitivity");
  const camSensVal = $("cam-sensitivity-val");
  if (camSensSlider && camSensVal) {
    const syncCamSensUi = (s) => {
      camSensSlider.value = String(Math.round(s * 100));
      camSensVal.textContent = `${s.toFixed(2)}x`;
    };
    syncCamSensUi(cameraCtrl.sensitivity);
    camSensSlider.addEventListener("input", () => {
      const saved = writeStoredCameraSensitivity(window.localStorage, Number(camSensSlider.value) / 100);
      cameraCtrl.setSensitivity(saved);
      syncCamSensUi(saved);
    });
  }

  $("btn-glove-serial").addEventListener("click", async () => {
    controller.setSource("glove");
    try {
      await gloveCtrl.connectSerial();
    } catch (err) {
      $("glove-status").textContent = err.message;
    }
  });
  $("btn-glove-mock").addEventListener("click", () => {
    controller.setSource("glove");
    gloveCtrl.startMockAuto();
  });
  $("btn-glove-cal").addEventListener("click", () => gloveCtrl.startCalibration(5));

  const sliders = [...document.querySelectorAll(".f-slider")];
  sliders.forEach((sl) => {
    sl.addEventListener("input", () => {
      sl.nextElementSibling.textContent = `${sl.value}%`;
      gloveCtrl.stopMock();
      gloveCtrl.applyManualCurls(sliders.map((s) => Number(s.value) / 100));
    });
  });
  document.querySelectorAll(".preset-glove").forEach((btn) => {
    btn.addEventListener("click", () => {
      controller.setSource("glove");
      gloveCtrl.stopMock();
      const vals = btn.dataset.curls.split(",").map(Number);
      sliders.forEach((s, i) => {
        s.value = vals[i];
        s.nextElementSibling.textContent = `${vals[i]}%`;
      });
      gloveCtrl.applyManualCurls(vals.map((v) => v / 100));
    });
  });

  $("btn-export").addEventListener("click", async () => {
    const payload = controller.buildTelemetryPayload({ engine: gestureCore.backend });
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
    a.download = `spacemotion-demo-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  window.addEventListener(
    "keydown",
    (e) => {
      if (sceneHost.capabilities.partsTray && !e.repeat && e.isTrusted && e.code === "KeyP" && !e.target?.closest?.("input, textarea")) {
        void controller.togglePartsTray();
      }
      if (e.ctrlKey && e.altKey && e.code === "KeyM") {
        e.preventDefault();
        controller.setSource("mouse");
      }
    },
    true
  );

  window.addEventListener("keydown", (e) => {
    if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
    if (e.key === "1") controller.setSource("mouse");
    else if (e.key === "2") controller.setSource("camera");
    else if (e.key === "3") controller.setSource("glove");
  });
}

init();
