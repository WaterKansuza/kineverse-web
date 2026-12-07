/**
 * VoiceSession: Bilingual (EN/VI) SpeechRecognition / Whisper -> voice-nlu -> SceneHost.performVoiceAction.
 * Uses local NLU by default without probing /api/voice/status unless aiEndpoint is explicitly configured.
 */
import { parseCommand, describe, describeOne, PARTS, partName } from "./voice-nlu.js";
import { createWhisperStt } from "./whisper-stt.js";
import { createVietnameseTts } from "./vietnamese-tts.js";

export { describeOne };

const STT_STORAGE_KEY = "kineverse.sttBackend";
const LISTEN_LANG_STORAGE_KEY = "kineverse.voiceListenLang";
const REPLY_LANG_STORAGE_KEY = "kineverse.voiceReplyLang";

function readStoredBackend(storage) {
  try {
    const val = storage?.getItem?.(STT_STORAGE_KEY);
    return val === "whisper" || val === "webspeech" ? val : null;
  } catch {
    return null;
  }
}

function readStoredLang(storage, key) {
  try {
    const val = storage?.getItem?.(key);
    return val === "en" || val === "vi" ? val : null;
  } catch {
    return null;
  }
}

function writeStored(storage, key, value) {
  try {
    storage?.setItem?.(key, value);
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
 *   onBackendChange?: ((backend: string) => void) | null,
 *   onLangChange?: ((langs: { listenLang: "en" | "vi", replyLang: "en" | "vi" }) => void) | null,
 *   defaultListenLang?: "en" | "vi",
 *   defaultReplyLang?: "en" | "vi",
 *   getControlMode?: () => string,
 *   aiEndpoint?: string | null,
 *   askAI?: ((text: string) => Promise<{ reply?: string, actions?: any[] }>) | null,
 *   SpeechRecognitionCtor?: any,
 *   speakFn?: (text: string, lang?: "en" | "vi") => void,
 * }} opts
 */
export function createVoiceSession({
  sceneHost,
  ui,
  onBusyChange,
  onBackendChange = null,
  onLangChange = null,
  defaultListenLang = "en",
  defaultReplyLang = "vi",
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

  let listenLang =
    readStoredLang(storage, LISTEN_LANG_STORAGE_KEY) ?? (defaultListenLang === "vi" ? "vi" : "en");
  let replyLang =
    readStoredLang(storage, REPLY_LANG_STORAGE_KEY) ?? (defaultReplyLang === "en" ? "en" : "vi");

  onLangChange?.({ listenLang, replyLang });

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
        selected: sceneHost.selected == null ? null : partName(sceneHost.selected, replyLang),
        parts: PARTS.map((p) => ({
          index: p.index,
          name: replyLang === "en" ? p.nameEn : p.name,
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
      if (ui.speakEnabled()) speakFn(text, replyLang);
      return;
    }
    if (!ui.speakEnabled() || !ttsPlayer) return;
    void ttsPlayer.speak(text, { lang: replyLang });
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

    let plan = parseCommand(trimmed, { replyLang });
    let engine = "tại chỗ";

    if (!plan && aiAvailable) {
      ui.setReply(replyLang === "en" ? "Asking AI…" : "Đang hỏi AI…");
      try {
        const res = await (askAI ? askAI(trimmed) : defaultAskAI(trimmed));
        const actions = (res.actions || [])
          .filter((a) => a && a.type)
          .map((a) => ({ ...a, part: Number.isInteger(a.part) && a.part >= 0 ? a.part : null }));
        plan = {
          actions,
          reply:
            res.reply ||
            (actions.length
              ? describe(actions, replyLang)
              : replyLang === "en"
                ? "I didn't quite catch that."
                : "Mình chưa rõ ý bạn."),
        };
        engine = "AI";
      } catch (err) {
        const msg =
          replyLang === "en"
            ? `AI did not respond (${err.message}). Try a short command, e.g. "scale up dragon head".`
            : `AI không phản hồi (${err.message}). Hãy nói lệnh ngắn, ví dụ: "phóng to đầu rồng".`;
        ui.setReply(msg);
        speak(replyLang === "en" ? "I did not understand that command." : "Mình chưa hiểu lệnh này.");
        return null;
      }
    }

    if (!plan) {
      const msg =
        replyLang === "en"
          ? 'Unrecognized command. Try: "place dragon head", "scale up dragon head", "rotate 360 degrees".'
          : 'Mình chưa hiểu. Thử: "phóng to đầu rồng", "xoay 360 độ", "di chuyển sang trái".';
      ui.setReply(msg);
      speak(replyLang === "en" ? "I did not understand that command." : "Mình chưa hiểu lệnh này.");
      return null;
    }

    ui.setReply(plan.reply, engine);
    speak(plan.reply);

    const runPromise = queue.then(() => execute(plan.actions)).catch((err) => {
      const prefix = replyLang === "en" ? "Action failed: " : "Lỗi khi thực hiện: ";
      const msg = err?.name === "SceneActionError" ? err.message : prefix + err.message;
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

  function whisperModelName() {
    return listenLang === "en" ? "Whisper EN (base.en)" : "PhoWhisper VI";
  }

  function isWhisperReadyForCurrentLang(w) {
    if (!w) return false;
    if (typeof w.isReadyFor === "function") return w.isReadyFor(listenLang);
    return Boolean(w.isReady);
  }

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
    const modelLabel = whisperModelName();
    ui.setEngine(
      isWhisperReadyForCurrentLang(w)
        ? `${modelLabel} · NLU`
        : replyLang === "en"
          ? `Loading ${modelLabel} (first time)…`
          : `Đang tải ${modelLabel} (lần đầu)…`
    );
    void w.start({
      continuous,
      lang: listenLang,
      isMuted: () => continuous && isTtsSpeaking(),
      onProgress: (pct) => {
        if (!isWhisperReadyForCurrentLang(w)) {
          ui.setEngine(
            replyLang === "en"
              ? `Loading ${modelLabel} (${pct}%)…`
              : `Đang tải ${modelLabel} (${pct}%)…`
          );
        }
      },
      onReady: () => {
        ui.setEngine(`${whisperModelName()} · NLU`);
        if (active) {
          if (replyLang === "en") {
            ui.setReply(
              continuous
                ? `${whisperModelName()} ready (Always Listen) — speak anytime.`
                : `${whisperModelName()} ready — speak one command.`
            );
          } else {
            ui.setReply(
              continuous
                ? `${whisperModelName()} sẵn sàng (Luôn nghe) — hãy nói lệnh bất cứ lúc nào (bấm "■ Dừng luôn nghe" để tắt).`
                : `${whisperModelName()} sẵn sàng — hãy nói 1 câu lệnh.`
            );
          }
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
        ui.setReply((replyLang === "en" ? "Whisper error: " : "Lỗi Whisper: ") + (err?.message || err));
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
    writeStored(storage, STT_STORAGE_KEY, "whisper");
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
    writeStored(storage, STT_STORAGE_KEY, next);
    onBackendChange?.(next);
    ui.setEngine(
      next === "whisper"
        ? (isWhisperReadyForCurrentLang(whisperInstance)
            ? `${whisperModelName()} · NLU`
            : `${whisperModelName()} (tải lần đầu)`)
        : "Bộ hiểu lệnh tại chỗ"
    );
    if (wasActive) {
      startListening(wasContinuous);
    }
    return true;
  }

  function setListenLang(next) {
    if (next !== "en" && next !== "vi") return false;
    if (listenLang === next) return true;

    const wasActive = active;
    const wasContinuous = continuous;
    if (wasActive) stopListening();

    listenLang = next;
    writeStored(storage, LISTEN_LANG_STORAGE_KEY, next);
    onLangChange?.({ listenLang, replyLang });

    if (sttBackend === "whisper") {
      ui.setEngine(
        isWhisperReadyForCurrentLang(whisperInstance)
          ? `${whisperModelName()} · NLU`
          : `${whisperModelName()} (tải lần đầu)`
      );
    }
    if (wasActive) {
      startListening(wasContinuous);
    }
    return true;
  }

  function setReplyLang(next) {
    if (next !== "en" && next !== "vi") return false;
    if (replyLang === next) return true;
    replyLang = next;
    writeStored(storage, REPLY_LANG_STORAGE_KEY, next);
    onLangChange?.({ listenLang, replyLang });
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

    inst.lang = listenLang === "en" ? "en-US" : "vi-VN";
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
          replyLang === "en"
            ? `Web Speech disconnected — switching to in-browser ${whisperModelName()}…`
            : "Web Speech không kết nối được — đang chuyển sang Whisper chạy trực tiếp trên trình duyệt…"
        )) {
          return;
        }
        networkRetryPending = true;
        ui.setReply(
          replyLang === "en"
            ? "Temporary speech connection lost — reconnecting…"
            : "Mất kết nối nhận giọng nói tạm thời — đang thử nối lại…"
        );
        return;
      }

      if ((e.error === "service-not-allowed" || e.error === "language-not-supported") && failoverToWhisper(
        replyLang === "en"
          ? `Browser blocked Web Speech — switching to in-browser ${whisperModelName()}…`
          : "Trình duyệt không dùng được Web Speech — đang chuyển sang Whisper chạy trực tiếp trên trình duyệt…"
      )) {
        return;
      }

      const why =
        replyLang === "en"
          ? ({
              "not-allowed": "Microphone permission denied. Allow mic access in the browser address bar.",
              "service-not-allowed": "Browser blocked speech recognition service.",
              "no-speech": "No speech detected.",
              network: "Speech recognition requires internet access.",
              "audio-capture": "No microphone found.",
              "language-not-supported": `Browser does not support ${listenLang === "en" ? "English" : "Vietnamese"} speech recognition.`,
            }[e.error] || "Microphone error: " + e.error)
          : ({
              "not-allowed": "Chưa cho phép micro. Bấm biểu tượng ổ khóa trên thanh địa chỉ để cấp quyền.",
              "service-not-allowed": "Trình duyệt chặn dịch vụ nhận giọng nói.",
              "no-speech": "Không nghe thấy gì.",
              network: "Nhận giọng nói cần Internet (dịch vụ của trình duyệt).",
              "audio-capture": "Không tìm thấy micro.",
              "language-not-supported": "Trình duyệt không hỗ trợ nhận giọng nói cho ngôn ngữ này.",
            }[e.error] || "Lỗi micro: " + e.error);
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
        ui.setReply((replyLang === "en" ? "Cannot start mic: " : "Không thể bật micro: ") + err.message);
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
      ui.setReply(
        replyLang === "en"
          ? "Speech recognition is unavailable in this browser. Use Chrome/Edge or type a command below."
          : "Trình duyệt này không hỗ trợ nhận giọng nói. Dùng Chrome hoặc Edge, hoặc gõ lệnh vào ô bên dưới."
      );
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
      ui.setReply(
        replyLang === "en"
          ? 'Always Listen is ON — speak commands anytime (click "■ Dừng luôn nghe" to stop).'
          : 'Đang bật Luôn nghe — hãy nói lệnh bất cứ lúc nào (bấm "■ Dừng luôn nghe" để tắt).'
      );
    }
    launchRecognition();
  }

  return {
    handle,
    startListening,
    stopListening,
    setSttBackend,
    setListenLang,
    setReplyLang,
    get busy() {
      return busy;
    },
    get sttBackend() {
      return sttBackend;
    },
    get listenLang() {
      return listenLang;
    },
    get replyLang() {
      return replyLang;
    },
    notePlaced(part, pos) {
      sceneHost.notePlaced?.(part, pos);
    },
    supported: sttBackend !== "none",
  };
}

export const createVoiceControl = createVoiceSession;
