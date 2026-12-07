/**
 * VoiceSession: Vietnamese SpeechRecognition / text -> voice-nlu -> SceneHost.performVoiceAction.
 * Uses local NLU by default without probing /api/voice/status unless aiEndpoint is explicitly configured.
 */
import { parseCommand, describe, describeOne, PARTS, partName } from "./voice-nlu.js";
import { createWhisperStt } from "./whisper-stt.js";
import { createVietnameseTts } from "./vietnamese-tts.js";

export { describeOne };

const STT_STORAGE_KEY = "kineverse.sttBackend";

function readStoredBackend(storage) {
  try {
    const val = storage?.getItem?.(STT_STORAGE_KEY);
    return val === "whisper" || val === "webspeech" ? val : null;
  } catch {
    return null;
  }
}

function writeStoredBackend(storage, value) {
  try {
    storage?.setItem?.(STT_STORAGE_KEY, value);
  } catch {}
}

/**
 * @param {{
 *   sceneHost: { performVoiceAction: (a: any, ctx?: any) => Promise<void>, notePlaced?: (i: number) => void },
 *   ui: {
 *     setHeard: (t: string) => void,
 *     setReply: (t: string, engine?: string) => void,
 *     setEngine: (t: string) => void,
 *     setMicActive: (active: boolean) => void,
 *     setListening: (on: boolean, keepOn?: boolean) => void,
 *     speakEnabled: () => boolean,
 *   },
 *   onBusyChange?: (busy: boolean) => void,
 *   getControlMode?: () => string,
 *   aiEndpoint?: string | null,
 *   askAI?: ((text: string) => Promise<{ reply?: string, actions?: any[] }>) | null,
 *   SpeechRecognitionCtor?: any,
 *   speakFn?: (text: string) => void,
 * }} opts
 */
export function createVoiceSession({
  sceneHost,
  ui,
  onBusyChange,
  onBackendChange = null,
  getControlMode = () => "mouse",
  aiEndpoint = null,
  askAI = null,
  SpeechRecognitionCtor = typeof window !== "undefined"
    ? (window.SpeechRecognition || window.webkitSpeechRecognition)
    : null,
  whisperStt = null,
  enableWhisperFallback = true,
  maxWebSpeechNetworkRetries = 1,
  tts = null,
  speakFn = null,
  isSpeakingFn = null,
  storage = typeof window !== "undefined" ? window.localStorage : null,
  restartDelayMs = 250,
  maxBackoffMs = 3000,
}) {
  let busy = false;
  let queue = Promise.resolve();
  let aiAvailable = Boolean(askAI);

  if (askAI) {
    ui.setEngine("AI + Bộ hiểu lệnh tại chỗ");
  } else if (aiEndpoint && typeof fetch === "function") {
    fetch(`${aiEndpoint}/status`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        aiAvailable = Boolean(j?.ai);
        ui.setEngine(aiAvailable ? `AI: ${j.model}` : "Bộ hiểu lệnh tại chỗ");
      })
      .catch(() => ui.setEngine("Bộ hiểu lệnh tại chỗ"));
  } else {
    ui.setEngine("Bộ hiểu lệnh tại chỗ");
  }

  async function defaultAskAI(text) {
    const r = await fetch(aiEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text,
        selected: sceneHost.selected == null ? null : partName(sceneHost.selected),
        parts: PARTS.map((p) => ({
          index: p.index,
          name: p.name,
          on_field: sceneHost.placed ? sceneHost.placed.has(p.index) : false,
        })),
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  }

  const ttsPlayer =
    tts ??
    (speakFn
      ? null
      : createVietnameseTts());

  function clearSpeakGuard() {
    ttsPlayer?.stop?.();
  }

  function isTtsSpeaking() {
    return Boolean(ttsPlayer?.isSpeaking || isSpeakingFn?.());
  }

  function speak(text) {
    if (speakFn) {
      if (ui.speakEnabled()) speakFn(text);
      return;
    }
    if (!ui.speakEnabled() || !ttsPlayer) return;
    void ttsPlayer.speak(text);
  }

  async function execute(actions) {
    busy = true;
    onBusyChange?.(true);
    try {
      for (const a of actions) {
        await sceneHost.performVoiceAction(a, { getControlMode });
      }
    } finally {
      busy = false;
      onBusyChange?.(false);
    }
  }

  async function handle(text) {
    const trimmed = (text || "").trim();
    if (!trimmed) return null;
    ui.setHeard(trimmed);

    let plan = parseCommand(trimmed);
    let engine = "tại chỗ";

    if (!plan && aiAvailable) {
      ui.setReply("Đang hỏi AI…");
      try {
        const res = await (askAI ? askAI(trimmed) : defaultAskAI(trimmed));
        const actions = (res.actions || [])
          .filter((a) => a && a.type)
          .map((a) => ({ ...a, part: Number.isInteger(a.part) && a.part >= 0 ? a.part : null }));
        plan = {
          actions,
          reply: res.reply || (actions.length ? describe(actions) : "Mình chưa rõ ý bạn."),
        };
        engine = "AI";
      } catch (err) {
        ui.setReply(`AI không phản hồi (${err.message}). Hãy nói lệnh ngắn, ví dụ: "phóng to đầu rồng".`);
        speak("Mình chưa hiểu lệnh này.");
        return null;
      }
    }

    if (!plan) {
      const msg = 'Mình chưa hiểu. Thử: "phóng to đầu rồng", "xoay 360 độ", "di chuyển sang trái".';
      ui.setReply(msg);
      speak("Mình chưa hiểu lệnh này.");
      return null;
    }

    ui.setReply(plan.reply, engine);
    speak(plan.reply);

    const runPromise = queue.then(() => execute(plan.actions)).catch((err) => {
      const msg = err?.name === "SceneActionError" ? err.message : "Lỗi khi thực hiện: " + err.message;
      ui.setReply(msg);
      speak(msg);
    });
    queue = runPromise;
    await runPromise;
    return plan;
  }

  const UNRECOVERABLE_ERRORS = new Set([
    "not-allowed",
    "service-not-allowed",
    "audio-capture",
    "language-not-supported",
  ]);

  let whisperInstance = whisperStt;
  function canUseWhisper() {
    if (!enableWhisperFallback) return false;
    if (whisperInstance) return true;
    return typeof Worker !== "undefined" && typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);
  }
  function getWhisperStt() {
    if (!whisperInstance && canUseWhisper()) {
      whisperInstance = createWhisperStt();
    }
    return whisperInstance;
  }

  const storedBackend = readStoredBackend(storage);
  let sttBackend =
    storedBackend === "whisper" && canUseWhisper()
      ? "whisper"
      : SpeechRecognitionCtor
        ? "webspeech"
        : canUseWhisper()
          ? "whisper"
          : "none";
  onBackendChange?.(sttBackend);
  let rec = null;
  let active = false;
  let continuous = false;
  let restartTimer = null;
  let audioStarted = false;
  let consecutiveErrors = 0;
  let networkRetries = 0;
  let networkRetryPending = false;
  let startedAt = 0;
  let fatalError = false;
  let failingOver = false;

  function clearRestartTimer() {
    if (restartTimer != null) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
  }

  function scheduleRestart(useBackoff) {
    clearRestartTimer();
    if (!active || (!continuous && !networkRetryPending)) return;
    const delay = useBackoff
      ? Math.min(maxBackoffMs, restartDelayMs * Math.pow(2, Math.min(consecutiveErrors, 4)))
      : restartDelayMs;
    restartTimer = setTimeout(() => {
      restartTimer = null;
      if (!active || (!continuous && !networkRetryPending)) return;
      if (sttBackend === "webspeech" && !rec) launchRecognition();
    }, delay);
  }

  function stopListening() {
    clearRestartTimer();
    clearSpeakGuard();
    active = false;
    continuous = false;
    consecutiveErrors = 0;
    networkRetries = 0;
    networkRetryPending = false;
    const prev = rec;
    rec = null;
    try {
      if (typeof prev?.abort === "function") prev.abort();
      else prev?.stop?.();
    } catch {}
    try {
      whisperInstance?.stop?.();
    } catch {}
    ui.setMicActive(false);
    ui.setListening(false, false);
  }

  function launchWhisper() {
    const w = getWhisperStt();
    if (!w || !active) {
      stopListening();
      return;
    }
    ui.setEngine(
      w.isReady
        ? "Whisper tại chỗ · Bộ hiểu lệnh nội bộ"
        : "Đang tải Whisper tiếng Việt (lần đầu)…"
    );
    void w.start({
      continuous,
      isMuted: () => continuous && isTtsSpeaking(),
      onProgress: (pct) => {
        if (!w.isReady) ui.setEngine(`Đang tải Whisper (${pct}%)…`);
      },
      onReady: () => {
        ui.setEngine("Whisper tại chỗ · Bộ hiểu lệnh nội bộ");
        if (active) {
          ui.setReply(
            continuous
              ? 'Whisper sẵn sàng (Luôn nghe) — hãy nói lệnh bất cứ lúc nào (bấm "■ Dừng luôn nghe" để tắt).'
              : "Whisper sẵn sàng — hãy nói 1 câu lệnh."
          );
        }
      },
      onMicActive: (on) => {
        if (active) ui.setMicActive(on);
      },
      onTranscript: (text) => {
        if (active && text) void handle(text);
      },
      onEnd: () => {
        if (!active) return;
        active = false;
        continuous = false;
        ui.setMicActive(false);
        ui.setListening(false, false);
      },
      onError: (err) => {
        if (!active) return;
        ui.setReply("Lỗi Whisper: " + (err?.message || err));
        stopListening();
      },
    });
  }

  function failoverToWhisper(reasonText) {
    if (!canUseWhisper()) return false;
    failingOver = true;
    clearRestartTimer();
    networkRetryPending = false;
    const prev = rec;
    rec = null;
    try {
      if (typeof prev?.abort === "function") prev.abort();
      else prev?.stop?.();
    } catch {}
    sttBackend = "whisper";
    writeStoredBackend(storage, "whisper");
    onBackendChange?.("whisper");
    ui.setReply(reasonText);
    launchWhisper();
    failingOver = false;
    return true;
  }

  function setSttBackend(next) {
    if (next !== "webspeech" && next !== "whisper") return false;
    if (next === "webspeech" && !SpeechRecognitionCtor) return false;
    if (next === "whisper" && !canUseWhisper()) return false;
    if (sttBackend === next) return true;

    const wasActive = active;
    const wasContinuous = continuous;
    if (wasActive) stopListening();

    sttBackend = next;
    networkRetries = 0;
    writeStoredBackend(storage, next);
    onBackendChange?.(next);
    ui.setEngine(
      next === "whisper"
        ? (whisperInstance?.isReady ? "Whisper tại chỗ · Bộ hiểu lệnh nội bộ" : "Whisper tại chỗ (sẽ tải lần đầu)")
        : "Bộ hiểu lệnh tại chỗ"
    );
    if (wasActive) {
      startListening(wasContinuous);
    }
    return true;
  }

  function launchRecognition() {
    if (!active) return;
    if (sttBackend === "whisper") {
      launchWhisper();
      return;
    }
    const inst = new SpeechRecognitionCtor();
    rec = inst;
    audioStarted = false;
    fatalError = false;
    networkRetryPending = false;
    startedAt = Date.now();

    inst.lang = "vi-VN";
    inst.interimResults = false;
    inst.maxAlternatives = 1;
    inst.continuous = continuous;

    inst.onaudiostart = () => {
      if (rec !== inst) return;
      audioStarted = true;
      consecutiveErrors = 0;
      if (active) ui.setMicActive(true);
    };
    inst.onaudioend = () => {
      if (rec !== inst) return;
      ui.setMicActive(false);
    };
    inst.onresult = (e) => {
      if (rec !== inst) return;
      networkRetries = 0;
      if (continuous && isTtsSpeaking()) return;
      let finalText = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) finalText += e.results[i][0].transcript;
      }
      if (finalText) void handle(finalText);
    };
    inst.onerror = (e) => {
      if (rec !== inst || failingOver) return;
      ui.setMicActive(false);
      if (continuous && (e.error === "no-speech" || e.error === "aborted")) return;

      if (e.error === "network") {
        networkRetries += 1;
        if (networkRetries > maxWebSpeechNetworkRetries && failoverToWhisper(
          "Web Speech không kết nối được — đang chuyển sang Whisper chạy trực tiếp trên trình duyệt…"
        )) {
          return;
        }
        networkRetryPending = true;
        ui.setReply("Mất kết nối nhận giọng nói tạm thời — đang thử nối lại…");
        return;
      }

      if ((e.error === "service-not-allowed" || e.error === "language-not-supported") && failoverToWhisper(
        "Trình duyệt không dùng được Web Speech — đang chuyển sang Whisper chạy trực tiếp trên trình duyệt…"
      )) {
        return;
      }

      const why =
        {
          "not-allowed": "Chưa cho phép micro. Bấm biểu tượng ổ khóa trên thanh địa chỉ để cấp quyền.",
          "service-not-allowed": "Trình duyệt chặn dịch vụ nhận giọng nói.",
          "no-speech": "Không nghe thấy gì.",
          network: "Nhận giọng nói cần Internet (dịch vụ của trình duyệt).",
          "audio-capture": "Không tìm thấy micro.",
          "language-not-supported": "Trình duyệt không hỗ trợ nhận giọng nói tiếng Việt.",
        }[e.error] || "Lỗi micro: " + e.error;
      ui.setReply(why);
      if (UNRECOVERABLE_ERRORS.has(e.error)) {
        fatalError = true;
        continuous = false;
      }
    };
    inst.onend = () => {
      if (rec !== inst || failingOver) return;
      ui.setMicActive(false);
      rec = null;
      if (!active || fatalError || (!continuous && !networkRetryPending)) {
        active = false;
        continuous = false;
        networkRetryPending = false;
        ui.setListening(false, false);
        return;
      }
      const healthy = !networkRetryPending && (audioStarted || Date.now() - startedAt >= 1500);
      if (healthy) {
        consecutiveErrors = 0;
        scheduleRestart(false);
      } else {
        consecutiveErrors += 1;
        scheduleRestart(true);
      }
    };

    try {
      inst.start();
    } catch (err) {
      if (rec === inst) rec = null;
      if (active && continuous) {
        consecutiveErrors += 1;
        scheduleRestart(true);
      } else {
        stopListening();
        ui.setReply("Không thể bật micro: " + err.message);
      }
    }
  }

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && active && continuous && sttBackend === "webspeech" && !rec && restartTimer == null) {
        launchRecognition();
      }
    });
  }

  function startListening(keepOn = false) {
    if (sttBackend === "none") {
      ui.setReply("Trình duyệt này không hỗ trợ nhận giọng nói. Dùng Chrome hoặc Edge, hoặc gõ lệnh vào ô bên dưới.");
      return;
    }
    const wantContinuous = Boolean(keepOn);
    if (active) {
      const wasSameMode = continuous === wantContinuous;
      stopListening();
      if (wasSameMode || !wantContinuous) return;
    }
    active = true;
    continuous = wantContinuous;
    consecutiveErrors = 0;
    networkRetries = 0;
    networkRetryPending = false;
    ui.setListening(true, continuous);
    if (continuous && sttBackend === "webspeech") {
      ui.setReply('Đang bật Luôn nghe — hãy nói lệnh bất cứ lúc nào (bấm "■ Dừng luôn nghe" để tắt).');
    }
    launchRecognition();
  }

  return {
    handle,
    startListening,
    stopListening,
    setSttBackend,
    get busy() {
      return busy;
    },
    get sttBackend() {
      return sttBackend;
    },
    notePlaced(part, pos) {
      sceneHost.notePlaced?.(part, pos);
    },
    supported: sttBackend !== "none",
  };
}

export const createVoiceControl = createVoiceSession;
