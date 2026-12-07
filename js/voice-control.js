/**
 * VoiceSession: Vietnamese SpeechRecognition / text -> voice-nlu -> SceneHost.performVoiceAction.
 * Uses local NLU by default without probing /api/voice/status unless aiEndpoint is explicitly configured.
 */
import { parseCommand, describe, describeOne, PARTS, partName } from "./voice-nlu.js";

export { describeOne };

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
  getControlMode = () => "mouse",
  aiEndpoint = null,
  askAI = null,
  SpeechRecognitionCtor = typeof window !== "undefined"
    ? (window.SpeechRecognition || window.webkitSpeechRecognition)
    : null,
  speakFn = null,
  restartDelayMs = 300,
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

  let viVoice = null;
  function pickVoice() {
    if (typeof speechSynthesis !== "undefined") {
      viVoice = speechSynthesis.getVoices().find((v) => /^vi/i.test(v.lang)) || null;
    }
  }
  if (typeof window !== "undefined" && "speechSynthesis" in window) {
    pickVoice();
    speechSynthesis.onvoiceschanged = pickVoice;
  }

  function speak(text) {
    if (speakFn) {
      if (ui.speakEnabled()) speakFn(text);
      return;
    }
    if (!ui.speakEnabled() || typeof window === "undefined" || !("speechSynthesis" in window)) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "vi-VN";
    if (viVoice) u.voice = viVoice;
    u.rate = 1.05;
    speechSynthesis.speak(u);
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

  const FATAL_ERRORS = new Set([
    "not-allowed",
    "service-not-allowed",
    "audio-capture",
    "network",
    "language-not-supported",
  ]);

  let rec = null;
  let active = false;
  let continuous = false;
  let restartTimer = null;
  let audioStarted = false;
  let rapidFailures = 0;
  let startedAt = 0;
  let fatalError = false;

  function clearRestartTimer() {
    if (restartTimer != null) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
  }

  function stopListening() {
    clearRestartTimer();
    active = false;
    continuous = false;
    const prev = rec;
    rec = null;
    try {
      prev?.stop();
    } catch {}
    ui.setMicActive(false);
    ui.setListening(false, false);
  }

  function launchRecognition() {
    if (!active) return;
    const inst = new SpeechRecognitionCtor();
    rec = inst;
    audioStarted = false;
    fatalError = false;
    startedAt = Date.now();

    inst.lang = "vi-VN";
    inst.interimResults = false;
    inst.maxAlternatives = 1;
    inst.continuous = continuous;

    inst.onaudiostart = () => {
      if (rec !== inst) return;
      audioStarted = true;
      rapidFailures = 0;
      if (active) ui.setMicActive(true);
    };
    inst.onaudioend = () => {
      if (rec !== inst) return;
      ui.setMicActive(false);
    };
    inst.onresult = (e) => {
      if (rec !== inst) return;
      let finalText = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) finalText += e.results[i][0].transcript;
      }
      if (finalText) void handle(finalText);
    };
    inst.onerror = (e) => {
      if (rec !== inst) return;
      ui.setMicActive(false);
      if (continuous && e.error === "no-speech") return;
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
      if (FATAL_ERRORS.has(e.error)) {
        fatalError = true;
        continuous = false;
      }
    };
    inst.onend = () => {
      if (rec !== inst) return;
      ui.setMicActive(false);
      rec = null;
      if (!active || !continuous || fatalError) {
        active = false;
        continuous = false;
        ui.setListening(false, false);
        return;
      }
      if (!audioStarted && Date.now() - startedAt < 1000) {
        rapidFailures += 1;
      } else {
        rapidFailures = 0;
      }
      if (rapidFailures >= 2) {
        active = false;
        continuous = false;
        ui.setListening(false, false);
        ui.setReply("Chế độ Luôn nghe bị trình duyệt ngắt liên tục. Hãy kiểm tra quyền micro/mạng hoặc dùng nút Nói (F2).");
        return;
      }
      clearRestartTimer();
      restartTimer = setTimeout(() => {
        restartTimer = null;
        if (active && continuous) launchRecognition();
      }, restartDelayMs);
    };

    try {
      inst.start();
    } catch (err) {
      stopListening();
      ui.setReply("Không thể bật micro: " + err.message);
    }
  }

  function startListening(keepOn = false) {
    if (!SpeechRecognitionCtor) {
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
    rapidFailures = 0;
    ui.setListening(true, continuous);
    launchRecognition();
  }

  return {
    handle,
    startListening,
    stopListening,
    get busy() {
      return busy;
    },
    notePlaced(part, pos) {
      sceneHost.notePlaced?.(part, pos);
    },
    supported: Boolean(SpeechRecognitionCtor),
  };
}

export const createVoiceControl = createVoiceSession;
