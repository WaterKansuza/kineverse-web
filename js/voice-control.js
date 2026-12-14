/**
 * VoiceSession: Bilingual (EN/VI) SpeechRecognition / Whisper -> voice-nlu -> SceneHost.performVoiceAction.
 * Uses local NLU by default without probing /api/voice/status unless aiEndpoint is explicitly configured.
 */
import {
  parseCommand,
  describe,
  describeOne,
  PARTS,
  partName,
  normalize,
  isTextEcho,
  selectBestAlternative,
  evaluateAlwaysListenGate,
} from "./voice-nlu.js";
import { createWhisperStt } from "./whisper-stt.js";
import { createVietnameseTts } from "./vietnamese-tts.js";

export { describeOne };

const TRAILING_CONNECTOR_RE = /(?:^| )(?:and|then|after|after that|or|roi|va|sau do|tiep|tiep theo|xong)$/;
const TRAILING_INCOMPLETE_RE = /(?:^| )(?:dragon|con rong|bridge|cau|mat|mat cau|nhip|deck|span|road|tru|pillar|pier|part|chi tiet|rotate|xoay|quay|scale|phong|thu|move|di chuyen|place|dat|select|chon|make|make it|by|to|sang|ve)$/;
const TRAILING_NUMBER_PREFIX_RE = /(?:^| )(?:hundred|thousand|tram|muoi)$/;
const TRAILING_BARE_NUMBER_RE = /(?:^| )\d+(?:\.\d+)?$/;
const LEADING_CONNECTOR_RE = /^(?:and then|after that|and|then|sau do|tiep theo|tiep do|va sau do|roi|va|xong)\s+/;

/**
 * Returns true when an interim Web Speech transcript already forms a complete,
 * unambiguous command safe to execute early without cutting off an in-progress clause.
 * @param {string} text
 * @returns {boolean}
 */
export function canEarlyCommitInterim(text) {
  const norm = normalize(text);
  if (!norm) return false;
  if (TRAILING_CONNECTOR_RE.test(norm)) return false;
  if (TRAILING_INCOMPLETE_RE.test(norm)) return false;
  if (TRAILING_NUMBER_PREFIX_RE.test(norm)) return false;
  const plan = parseCommand(text);
  if (!plan) return false;
  const hasNumericOp = plan.actions.some((a) => a.type === "rotate" || a.type === "scale");
  if (hasNumericOp && TRAILING_BARE_NUMBER_RE.test(norm)) return false;
  return true;
}

/**
 * Computes any remaining unexecuted tail when `isFinal` arrives after an early-committed interim.
 * @param {string} fullFinalText
 * @param {string} committedText
 * @returns {string}
 */
export function extractRemainingTail(fullFinalText, committedText) {
  const full = normalize(fullFinalText);
  const committed = normalize(committedText);
  if (!full || !committed) return fullFinalText || "";
  if (full === committed || committed.startsWith(full)) return "";
  if (full.startsWith(committed + " ")) {
    const rest = full.slice(committed.length).trim().replace(LEADING_CONNECTOR_RE, "").trim();
    return rest;
  }
  const fullPlan = parseCommand(full);
  const committedPlan = parseCommand(committed);
  if (fullPlan && committedPlan && JSON.stringify(fullPlan.actions) === JSON.stringify(committedPlan.actions)) {
    return "";
  }
  if (!fullPlan && committedPlan && full.split(" ").length <= committed.split(" ").length + 1) {
    return "";
  }
  return fullFinalText;
}

const STT_STORAGE_KEY = "spacemotion.sttBackend";
const LISTEN_LANG_STORAGE_KEY = "spacemotion.voiceListenLang";
const REPLY_LANG_STORAGE_KEY = "spacemotion.voiceReplyLang";
const LEGACY_STORAGE_KEYS = Object.freeze({
  [STT_STORAGE_KEY]: "kineverse.sttBackend",
  [LISTEN_LANG_STORAGE_KEY]: "kineverse.voiceListenLang",
  [REPLY_LANG_STORAGE_KEY]: "kineverse.voiceReplyLang",
});

function readStoredBackend(storage) {
  try {
    const val = storage?.getItem?.(STT_STORAGE_KEY) ?? storage?.getItem?.("kineverse.sttBackend");
    return val === "whisper" || val === "webspeech" ? val : null;
  } catch {
    return null;
  }
}

function readStoredLang(storage, key) {
  try {
    const val = storage?.getItem?.(key) ?? storage?.getItem?.(LEGACY_STORAGE_KEYS[key]);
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
 *   sceneHost: { performVoiceAction: (a: any, ctx?: any) => Promise<void>, notePlaced?: (i: number) => void, placed?: Map<any, any> },
 *   ui: {
 *     setHeard: (t: string, meta?: { interim?: boolean }) => void,
 *     setReply: (t: string, engine?: string) => void,
 *     setEngine: (t: string) => void,
 *     setMicActive: (active: boolean) => void,
 *     setListening: (on: boolean, keepOn?: boolean) => void,
 *     speakEnabled: () => boolean,
 *   },
 *   onBusyChange?: (busy: boolean) => void,
 *   onBackendChange?: ((backend: string) => void) | null,
 *   onLangChange?: ((langs: { listenLang: "en" | "vi", replyLang: "en" | "vi" }) => void) | null,
 *   onVoiceState?: ((state: Record<string, any>) => void) | null,
 *   onAudioLevel?: ((level: number) => void) | null,
 *   earcon?: { playStart?: () => void, playCommit?: () => void, playError?: () => void } | null,
 *   earlyCommitMs?: number,
 *   continuousResumeHudMs?: number,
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
  onVoiceState = null,
  onAudioLevel = null,
  earcon = null,
  earlyCommitMs = 350,
  continuousResumeHudMs = 1800,
  ttsHoldoffMs = undefined,
  attentionWindowMs = 7000,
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

  const effectiveTtsHoldoffMs = ttsHoldoffMs ?? (isSpeakingFn ? 0 : 300);

  function clearSpeakGuard() {
    ttsPlayer?.stop?.();
  }

  function isTtsSpeaking() {
    return Boolean(ttsPlayer?.isSpeaking || isSpeakingFn?.());
  }

  function isEchoGuarded() {
    if (isTtsSpeaking()) return true;
    const endedAt = Number(ttsPlayer?.lastEndedAt || 0);
    if (effectiveTtsHoldoffMs > 0 && endedAt > 0 && Date.now() - endedAt < effectiveTtsHoldoffMs) {
      return true;
    }
    return false;
  }

  function isSelfEchoTranscript(text) {
    const spoken = ttsPlayer?.lastSpokenText;
    if (!spoken) return false;
    const endedAt = Number(ttsPlayer?.lastEndedAt || 0);
    if (!isTtsSpeaking() && endedAt > 0 && Date.now() - endedAt > 4000) return false;
    return isTextEcho(text, spoken);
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

  async function handle(text, { fromContinuous = false } = {}) {
    const trimmed = (text || "").trim();
    if (!trimmed) return null;
    if (fromContinuous && (isEchoGuarded() || isSelfEchoTranscript(trimmed))) {
      return null;
    }
    clearResumeListeningTimer();
    if (!fromContinuous) ui.setHeard(trimmed, { interim: false });

    let plan = parseCommand(trimmed, { replyLang });
    let engine = "tại chỗ";

    if (fromContinuous) {
      if (!plan) {
        ui.setHeard(trimmed, { interim: false });
        emitListeningState({ speaking: false });
        return null;
      }
      const inAttentionWindow = lastSuccessAt > 0 && Date.now() - lastSuccessAt < attentionWindowMs;
      const gate = evaluateAlwaysListenGate(trimmed, plan, { inAttentionWindow });
      if (!gate.ok) {
        ui.setHeard(trimmed, { interim: false });
        emitListeningState({ speaking: false });
        return null;
      }
    }
    ui.setHeard(trimmed, { interim: false });

    if (!plan && aiAvailable) {
      ui.setReply(replyLang === "en" ? "Asking AI…" : "Đang hỏi AI…");
      onVoiceState?.({
        state: "transcribing",
        text: trimmed,
        continuous: Boolean(active && continuous),
        listenLang,
        replyLang,
        backend: "ai",
      });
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
        earcon?.playError?.();
        onVoiceState?.({
          state: "error",
          text: trimmed,
          reply: msg,
          continuous: Boolean(active && continuous),
          listenLang,
          replyLang,
          hasPlaced: Boolean(sceneHost.placed?.size),
        });
        scheduleReturnToListening();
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
      earcon?.playError?.();
      onVoiceState?.({
        state: "error",
        text: trimmed,
        reply: msg,
        continuous: Boolean(active && continuous),
        listenLang,
        replyLang,
        hasPlaced: Boolean(sceneHost.placed?.size),
      });
      scheduleReturnToListening();
      speak(replyLang === "en" ? "I did not understand that command." : "Mình chưa hiểu lệnh này.");
      return null;
    }

    ui.setReply(plan.reply, engine);
    earcon?.playCommit?.();
    onVoiceState?.({
      state: "executing",
      text: trimmed,
      reply: plan.reply,
      actions: plan.actions,
      continuous: Boolean(active && continuous),
      listenLang,
      replyLang,
      hasPlaced: Boolean(sceneHost.placed?.size),
    });
    speak(plan.reply);

    const runPromise = queue
      .then(async () => {
        await execute(plan.actions);
        lastSuccessAt = Date.now();
        lastExecutedActions = plan.actions;
        onVoiceState?.({
          state: "done",
          text: trimmed,
          reply: plan.reply,
          actions: plan.actions,
          continuous: Boolean(active && continuous),
          listenLang,
          replyLang,
          hasPlaced: Boolean(sceneHost.placed?.size),
        });
        scheduleReturnToListening();
      })
      .catch((err) => {
        const prefix = replyLang === "en" ? "Action failed: " : "Lỗi khi thực hiện: ";
        const msg = err?.name === "SceneActionError" ? err.message : prefix + err.message;
        ui.setReply(msg);
        earcon?.playError?.();
        onVoiceState?.({
          state: "error",
          text: trimmed,
          reply: msg,
          continuous: Boolean(active && continuous),
          listenLang,
          replyLang,
          hasPlaced: Boolean(sceneHost.placed?.size),
        });
        scheduleReturnToListening();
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
  let interimTimer = null;
  let resumeListeningTimer = null;
  let lastInterimText = "";
  let prevInterimActionSig = "";
  let earlyCommittedText = "";
  let earlyCommittedIndex = null;
  let lastExecutedActions = [];
  let lastSuccessAt = 0;
  let sessionHadResult = false;
  let sessionHadError = false;
  let audioStarted = false;
  let consecutiveErrors = 0;
  let networkRetries = 0;
  let networkRetryPending = false;
  let startedAt = 0;
  let fatalError = false;
  let failingOver = false;

  function whisperModelName() {
    const base = listenLang === "en" ? "Whisper EN (tiny)" : "PhoWhisper VI";
    const dev = whisperInstance?.getDeviceFor?.(listenLang);
    return dev === "webgpu" ? `${base} · WebGPU` : base;
  }

  function isWhisperReadyForCurrentLang(w) {
    if (!w) return false;
    if (typeof w.isReadyFor === "function") return w.isReadyFor(listenLang);
    return Boolean(w.isReady);
  }

  function clearInterimTimer() {
    if (interimTimer != null) {
      clearTimeout(interimTimer);
      interimTimer = null;
    }
  }

  function clearResumeListeningTimer() {
    if (resumeListeningTimer != null) {
      clearTimeout(resumeListeningTimer);
      resumeListeningTimer = null;
    }
  }

  function emitListeningState({ speaking = false, ready } = {}) {
    if (!active) return;
    onVoiceState?.({
      state: "listening",
      speaking,
      continuous,
      backend: sttBackend,
      listenLang,
      replyLang,
      ready: ready ?? (sttBackend === "whisper" ? isWhisperReadyForCurrentLang(whisperInstance) : true),
      lastActions: lastExecutedActions,
      hasPlaced: Boolean(sceneHost.placed?.size),
    });
  }

  function scheduleReturnToListening() {
    clearResumeListeningTimer();
    if (!active || !continuous) return;
    resumeListeningTimer = setTimeout(() => {
      resumeListeningTimer = null;
      if (!active || !continuous || busy) return;
      emitListeningState({ speaking: false });
    }, continuousResumeHudMs);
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

  function stopListening(opts = {}) {
    clearRestartTimer();
    clearInterimTimer();
    clearResumeListeningTimer();
    clearSpeakGuard();
    active = false;
    continuous = false;
    lastInterimText = "";
    earlyCommittedText = "";
    earlyCommittedIndex = null;
    lastExecutedActions = [];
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
    onAudioLevel?.(0);
    ui.setMicActive(false);
    ui.setListening(false, false);
    if (!opts.keepHud && !busy) {
      onVoiceState?.({ state: "idle" });
    }
  }

  function launchWhisper() {
    const w = getWhisperStt();
    if (!w || !active) {
      stopListening();
      return;
    }
    const modelLabel = whisperModelName();
    let decodedHadTranscript = false;
    ui.setEngine(
      isWhisperReadyForCurrentLang(w)
        ? `${modelLabel} · NLU`
        : replyLang === "en"
          ? `Loading ${modelLabel} (first time)…`
          : `Đang tải ${modelLabel} (lần đầu)…`
    );
    emitListeningState({ speaking: false, ready: isWhisperReadyForCurrentLang(w) });
    void w.start({
      continuous,
      lang: listenLang,
      isMuted: () => continuous && isEchoGuarded(),
      onProgress: (pct) => {
        if (!isWhisperReadyForCurrentLang(w)) {
          ui.setEngine(
            replyLang === "en"
              ? `Loading ${modelLabel} (${pct}%)…`
              : `Đang tải ${modelLabel} (${pct}%)…`
          );
          onVoiceState?.({
            state: "transcribing",
            text: replyLang === "en" ? `Loading ${modelLabel} (${pct}%)…` : `Đang tải ${modelLabel} (${pct}%)…`,
            continuous: Boolean(active && continuous),
            backend: "whisper",
            listenLang,
            replyLang,
          });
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
          emitListeningState({ speaking: false, ready: true });
        }
      },
      onAudioLevel: (lvl) => {
        if (active) onAudioLevel?.(lvl);
      },
      onMicActive: (on) => {
        if (active) ui.setMicActive(on);
        if (active && continuous && on && !busy) {
          clearResumeListeningTimer();
          emitListeningState({ speaking: true, ready: true });
        }
      },
      onTranscribing: (decoding) => {
        if (!active) return;
        if (decoding) {
          clearResumeListeningTimer();
          decodedHadTranscript = false;
          ui.setReply(replyLang === "en" ? "Transcribing speech…" : "Đang giải mã giọng nói…");
          onVoiceState?.({
            state: "transcribing",
            continuous: Boolean(active && continuous),
            backend: "whisper",
            listenLang,
            replyLang,
          });
        } else {
          onAudioLevel?.(0);
          if (active && continuous && !decodedHadTranscript && !busy) {
            emitListeningState({ speaking: false, ready: true });
          }
        }
      },
      onTranscript: (text) => {
        if (active && text) {
          decodedHadTranscript = true;
          sessionHadResult = true;
          void handle(text, { fromContinuous: continuous });
        }
      },
      onEnd: () => {
        if (!active) return;
        active = false;
        continuous = false;
        onAudioLevel?.(0);
        ui.setMicActive(false);
        ui.setListening(false, false);
        if (!sessionHadResult && !sessionHadError && !busy) {
          onVoiceState?.({ state: "idle" });
        }
      },
      onError: (err) => {
        if (!active) return;
        const msg = (replyLang === "en" ? "Whisper error: " : "Lỗi Whisper: ") + (err?.message || err);
        ui.setReply(msg);
        earcon?.playError?.();
        sessionHadError = true;
        onVoiceState?.({
          state: "error",
          reply: msg,
          listenLang,
          replyLang,
          hasPlaced: Boolean(sceneHost.placed?.size),
        });
        stopListening({ keepHud: true });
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
    clearInterimTimer();
    lastInterimText = "";
    prevInterimActionSig = "";
    earlyCommittedText = "";
    earlyCommittedIndex = null;

    const inst = new SpeechRecognitionCtor();
    rec = inst;
    audioStarted = false;
    fatalError = false;
    networkRetryPending = false;
    startedAt = Date.now();

    inst.lang = listenLang === "en" ? "en-US" : "vi-VN";
    inst.interimResults = true;
    inst.maxAlternatives = continuous ? 2 : 3;
    inst.continuous = continuous;

    if (!busy && resumeListeningTimer == null) {
      emitListeningState({ speaking: false });
    }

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
    inst.onspeechstart = () => {
      if (rec !== inst || !active) return;
      clearResumeListeningTimer();
      emitListeningState({ speaking: true });
    };
    inst.onspeechend = () => {
      if (rec !== inst || !active || earlyCommittedText || !lastInterimText) return;
      onVoiceState?.({
        state: "transcribing",
        text: lastInterimText,
        continuous: Boolean(active && continuous),
        backend: "webspeech",
        listenLang,
        replyLang,
      });
    };
    inst.onresult = (e) => {
      if (rec !== inst) return;
      networkRetries = 0;
      const startIdx = typeof e.resultIndex === "number" ? e.resultIndex : 0;
      if (earlyCommittedIndex !== null && startIdx !== earlyCommittedIndex) {
        earlyCommittedText = "";
        earlyCommittedIndex = null;
      }

      if (continuous && isEchoGuarded()) {
        clearInterimTimer();
        if (earlyCommittedIndex !== null) {
          for (let i = startIdx; i < e.results.length; i++) {
            if (e.results[i]?.isFinal) {
              earlyCommittedText = "";
              earlyCommittedIndex = null;
              break;
            }
          }
        }
        return;
      }

      const finalCandidates = [];
      const interimParts = [];
      let lastFinalRes = null;
      for (let i = startIdx; i < e.results.length; i++) {
        const res = e.results[i];
        const piece = res?.[0]?.transcript || "";
        if (res?.isFinal) {
          finalCandidates.push(piece);
          lastFinalRes = res;
        } else {
          interimParts.push(piece);
        }
      }
      const maxAlts = continuous ? 2 : 3;
      const prefixText = finalCandidates.slice(0, -1).join(" ").replace(/\s+/g, " ").trim();
      let finalText = finalCandidates.join(" ").replace(/\s+/g, " ").trim();
      if (lastFinalRes && finalCandidates.length > 0) {
        const altList = [];
        for (let k = 0; k < maxAlts; k++) {
          const altPiece = lastFinalRes[k]?.transcript;
          if (!altPiece) continue;
          altList.push(prefixText ? `${prefixText} ${altPiece}` : altPiece);
        }
        if (altList.length > 1) {
          const best = selectBestAlternative(altList, { replyLang, continuous });
          if (best.transcript) finalText = best.transcript;
        }
      }
      const interimText = interimParts.join(" ").replace(/\s+/g, " ").trim();

      if (finalText) {
        clearInterimTimer();
        sessionHadResult = true;
        prevInterimActionSig = "";
        if (earlyCommittedText) {
          const tail = extractRemainingTail(finalText, earlyCommittedText);
          earlyCommittedText = "";
          earlyCommittedIndex = null;
          lastInterimText = "";
          ui.setHeard(finalText, { interim: false });
          if (tail) void handle(tail, { fromContinuous: continuous });
        } else {
          lastInterimText = "";
          void handle(finalText, { fromContinuous: continuous });
        }
      }

      if (interimText) {
        const normInterim = normalize(interimText);
        const normCommitted = normalize(earlyCommittedText);
        if (
          earlyCommittedText &&
          earlyCommittedIndex === startIdx &&
          (normInterim === normCommitted || normCommitted.startsWith(normInterim))
        ) {
          return;
        }
        clearResumeListeningTimer();
        lastInterimText = interimText;
        ui.setHeard(interimText, { interim: true });
        onVoiceState?.({
          state: "interim",
          text: interimText,
          continuous: Boolean(active && continuous),
          backend: "webspeech",
          listenLang,
          replyLang,
        });
        clearInterimTimer();
        const interimPlan = canEarlyCommitInterim(interimText) ? parseCommand(interimText, { replyLang }) : null;
        const actionSig = interimPlan ? JSON.stringify(interimPlan.actions) : "";
        const hasExplicitNumeric = Boolean(
          interimPlan?.actions?.some((a) => (a.type === "rotate" || a.type === "scale") && /\d/.test(normInterim))
        );
        const stableInterim = !hasExplicitNumeric || (actionSig !== "" && actionSig === prevInterimActionSig);
        prevInterimActionSig = actionSig;
        if (interimPlan && stableInterim && normInterim !== normCommitted) {
          const snapshot = interimText;
          const commitIdx = startIdx;
          interimTimer = setTimeout(() => {
            interimTimer = null;
            if (rec !== inst || !active || (continuous && isEchoGuarded())) return;
            earlyCommittedText = snapshot;
            earlyCommittedIndex = commitIdx;
            sessionHadResult = true;
            void handle(snapshot, { fromContinuous: continuous });
            if (!continuous) {
              try {
                inst.stop?.();
              } catch {}
            }
          }, earlyCommitMs);
        }
      }
    };
    inst.onerror = (e) => {
      if (rec !== inst || failingOver) return;
      clearInterimTimer();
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
      sessionHadError = true;
      onVoiceState?.({
        state: "error",
        reply: why,
        listenLang,
        replyLang,
        hasPlaced: Boolean(sceneHost.placed?.size),
      });
      if (UNRECOVERABLE_ERRORS.has(e.error)) {
        fatalError = true;
        continuous = false;
      }
    };
    inst.onend = () => {
      if (rec !== inst || failingOver) return;
      clearInterimTimer();
      ui.setMicActive(false);
      rec = null;
      if (!active || fatalError || (!continuous && !networkRetryPending)) {
        active = false;
        continuous = false;
        networkRetryPending = false;
        lastInterimText = "";
        prevInterimActionSig = "";
        earlyCommittedText = "";
        earlyCommittedIndex = null;
        ui.setListening(false, false);
        if (!sessionHadResult && !sessionHadError && !busy) {
          onVoiceState?.({ state: "idle" });
        }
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
      if (wasSameMode && !wantContinuous) {
        if (sttBackend === "whisper" && whisperInstance?.hasBufferedSpeech?.() && typeof whisperInstance.commitAndStop === "function") {
          ui.setMicActive(false);
          ui.setListening(false, false);
          onVoiceState?.({ state: "transcribing", backend: "whisper", listenLang, replyLang });
          whisperInstance.commitAndStop();
          return;
        }
        if (sttBackend === "webspeech" && rec && lastInterimText && !earlyCommittedText) {
          onVoiceState?.({ state: "transcribing", text: lastInterimText, backend: "webspeech", listenLang, replyLang });
          try {
            rec.stop?.();
          } catch {}
          return;
        }
      }
      stopListening();
      if (wasSameMode || !wantContinuous) return;
    }
    active = true;
    continuous = wantContinuous;
    lastExecutedActions = [];
    clearResumeListeningTimer();
    sessionHadResult = false;
    sessionHadError = false;
    consecutiveErrors = 0;
    networkRetries = 0;
    networkRetryPending = false;
    earcon?.playStart?.();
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

  function prewarmWhisper() {
    if (!canUseWhisper()) return false;
    getWhisperStt()?.prewarm?.(listenLang);
    return true;
  }

  return {
    handle,
    startListening,
    stopListening,
    prewarmWhisper,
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
