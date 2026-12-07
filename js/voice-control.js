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

  let rec = null;
  let listening = false;
  let continuous = false;

  function stopListening() {
    ui.setMicActive(false);
    continuous = false;
    try {
      rec?.stop();
    } catch {}
    listening = false;
    ui.setListening(false, false);
  }

  function startListening(keepOn = false) {
    if (!SpeechRecognitionCtor) {
      ui.setReply("Trình duyệt này không hỗ trợ nhận giọng nói. Dùng Chrome hoặc Edge, hoặc gõ lệnh vào ô bên dưới.");
      return;
    }
    if (listening) {
      stopListening();
      return;
    }
    continuous = keepOn;
    rec = new SpeechRecognitionCtor();
    rec.lang = "vi-VN";
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.continuous = keepOn;
    rec.onaudiostart = () => {
      if (listening) ui.setMicActive(true);
    };
    rec.onaudioend = () => ui.setMicActive(false);
    rec.onresult = (e) => {
      let finalText = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) finalText += e.results[i][0].transcript;
      }
      if (finalText) void handle(finalText);
    };
    rec.onerror = (e) => {
      ui.setMicActive(false);
      const why =
        {
          "not-allowed": "Chưa cho phép micro. Bấm biểu tượng ổ khóa trên thanh địa chỉ để cấp quyền.",
          "no-speech": "Không nghe thấy gì.",
          network: "Nhận giọng nói cần Internet (dịch vụ của trình duyệt).",
          "audio-capture": "Không tìm thấy micro.",
        }[e.error] || "Lỗi micro: " + e.error;
      ui.setReply(why);
      if (e.error === "not-allowed" || e.error === "audio-capture") continuous = false;
    };
    rec.onend = () => {
      ui.setMicActive(false);
      listening = false;
      ui.setListening(false, false);
      if (continuous) setTimeout(() => continuous && startListening(true), 250);
    };
    rec.start();
    listening = true;
    ui.setListening(true, keepOn);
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
