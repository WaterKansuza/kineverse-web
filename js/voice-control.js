/**
 * Điều khiển bằng giọng nói cho Unity WebGL.
 * - Nghe: Web Speech API (Chrome/Edge, tiếng Việt vi-VN; dịch vụ nhận dạng của trình duyệt cần Internet).
 * - Hiểu: voice-nlu.js (tại chỗ) trước; câu không nhận ra -> POST /api/voice (Claude, nếu server bật AI).
 * - Làm: các thao tác Unity build hiện có: PlaceAtCentre, chuột phải chọn, giữ chuột trái kéo,
 *   Q/E xoay 15°, giữ S + phím +/- (bàn phím số) đổi kích thước 5%, Backspace về kích thước gốc, M, F, P.
 * - Đáp: hiện câu trả lời và đọc to (speechSynthesis vi-VN nếu máy có giọng tiếng Việt).
 */
import { parseCommand, describe, describeOne, partName, PARTS } from "./voice-nlu.js";

const sleep = ms => new Promise(r => setTimeout(r, ms));
const ROTATE_STEP = 15;   // Q/E = 15° (Unity hint "Q/E to turn 15°")
const SCALE_STEP = 5;     // S + '+' = +5%
const TRAY_PART_SPOTS = { x: 0.5, y: 0.5 }; // PlaceAtCentre puts the part at the view centre

export function createVoiceControl({ bridge, canvas, ui, onBusyChange, getControlMode = () => "mouse" }) {
  // Last known screen position (canvas 0..1) of each part on the field, so we can
  // right-click it to select. Unity sends no selection state, so this is tracked here.
  const placed = new Map();
  let selected = null;
  let busy = false;
  let queue = Promise.resolve();

  // ---------- low-level input into the Unity canvas ----------
  let lastX = null, lastY = null;
  function mouse(type, nx, ny, button, buttons) {
    const r = canvas.getBoundingClientRect();
    const x = r.left + nx * r.width, y = r.top + ny * r.height;
    const o = {
      clientX: x, clientY: y, button, buttons, bubbles: true,
      movementX: lastX == null ? 0 : x - lastX, movementY: lastY == null ? 0 : y - lastY,
      pointerId: 1, pointerType: "mouse", isPrimary: true,
    };
    canvas.dispatchEvent(new PointerEvent(type.replace("mouse", "pointer"), o));
    canvas.dispatchEvent(new MouseEvent(type, o));
    lastX = x; lastY = y;
  }
  function key(code, k, type) {
    canvas.focus({ preventScroll: true });
    window.dispatchEvent(new KeyboardEvent(type, { code, key: k, bubbles: true }));
  }
  // Unity reads keys once per frame: a press shorter than a frame is missed.
  // Measure the real frame time and hold/release each key for ~3 frames.
  let frameMs = 16;
  (function meter(prev) {
    requestAnimationFrame(now => {
      if (prev) frameMs = frameMs * 0.9 + Math.min(500, now - prev) * 0.1;
      meter(now);
    });
  })();
  const frames = n => Math.min(600, Math.max(50, n * frameMs));
  async function tap(code, k) {
    key(code, k, "keydown"); await sleep(frames(3)); key(code, k, "keyup"); await sleep(frames(3));
  }
  async function rightClick(p) {
    mouse("mousemove", p.x, p.y, 0, 0); await sleep(40);
    mouse("mousedown", p.x, p.y, 2, 2); await sleep(frames(3));
    mouse("mouseup", p.x, p.y, 2, 0); await sleep(frames(4));
  }
  async function drag(from, to, steps = 18) {
    const stepMs = frames(2);
    mouse("mousemove", from.x, from.y, 0, 0); await sleep(30);
    mouse("mousedown", from.x, from.y, 0, 1); await sleep(60);
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      mouse("mousemove", from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t, 0, 1);
      await sleep(stepMs);
    }
    mouse("mouseup", to.x, to.y, 0, 0); await sleep(120);
  }

  // In camera mode Unity takes its pointer from the hand, not the mouse.
  // Switch it to mouse mode just for the synthetic clicks/drags, then back.
  async function withMouse(fn) {
    const mode = getControlMode();
    if (mode === "mouse") return fn();
    bridge.setControlMode("mouse"); await sleep(frames(3));
    try { return await fn(); }
    finally { await sleep(frames(2)); bridge.setControlMode(mode); }
  }

  // ---------- selection ----------
  async function ensureSelected(part) {
    if (part == null) {
      if (selected == null && placed.size === 0) throw new UserError("Chưa có chi tiết nào trên sân. Hãy nói ví dụ: \"đặt đầu rồng\".");
      return selected;
    }
    if (!placed.has(part)) {
      bridge.instance.SendMessage("Part Tray", "PlaceAtCentre", part);
      placed.set(part, { ...TRAY_PART_SPOTS });
      selected = part;
      await sleep(500);
      return part;
    }
    if (selected !== part) {
      await withMouse(() => rightClick(placed.get(part)));
      selected = part;
    }
    return part;
  }

  // ---------- actions ----------
  async function run(a) {
    switch (a.type) {
      case "none": return;
      case "place": {
        if (placed.has(a.part)) { await ensureSelected(a.part); return; }
        await ensureSelected(a.part); return;
      }
      case "select": await ensureSelected(a.part); return;
      case "deselect": {
        await withMouse(() => rightClick({ x: 0.93, y: 0.12 })); selected = null; return;
      }
      case "rotate": {
        await ensureSelected(a.part);
        const presses = Math.max(1, Math.round(a.amount / ROTATE_STEP));
        const [code, k] = a.direction === "ccw" ? ["KeyQ", "q"] : ["KeyE", "e"];
        for (let i = 0; i < presses; i++) await tap(code, k);
        return;
      }
      case "scale": {
        await ensureSelected(a.part);
        const presses = Math.max(1, Math.round(a.amount / SCALE_STEP));
        const [code, k] = a.direction === "down" ? ["NumpadSubtract", "-"] : ["NumpadAdd", "+"];
        key("KeyS", "s", "keydown"); await sleep(frames(4));
        try { for (let i = 0; i < presses; i++) await tap(code, k); }
        finally { key("KeyS", "s", "keyup"); await sleep(frames(2)); }
        return;
      }
      case "reset_size": {
        await ensureSelected(a.part);
        await tap("Backspace", "Backspace"); return;
      }
      case "move": {
        // Axis tools (hold X/Y/Z + drag) move the *selected* part wherever the drag starts,
        // so this does not depend on knowing where the part is on screen.
        const part = await ensureSelected(a.part);
        const d = Math.max(0.03, (a.amount || 12) / 100) * 1.8;
        const plan = {
          right: ["KeyX", "x", d, 0], left: ["KeyX", "x", -d, 0],
          up: ["KeyY", "y", 0, -d], down: ["KeyY", "y", 0, d],
          far: ["KeyZ", "z", 0, -d], near: ["KeyZ", "z", 0, d],
        }[a.direction] || ["KeyX", "x", d, 0];
        const [code, k, dx, dy] = plan;
        // Start in empty space: top strip for sideways drags, left side for vertical ones
        // (left of centre, right of the Parts tray).
        const start = dx ? { x: 0.5 - dx / 2, y: 0.18 } : { x: 0.17, y: 0.5 - dy / 2 };
        const axisDrag = async (sx, sy, ex, ey) => {
          key(code, k, "keydown"); await sleep(frames(4));
          try { await drag({ x: sx, y: sy }, { x: ex, y: ey }); }
          finally { key(code, k, "keyup"); await sleep(frames(2)); }
        };
        await withMouse(async () => {
          await axisDrag(start.x, start.y, start.x + dx, start.y + dy);
          if (a.back) { await sleep(200); await axisDrag(start.x + dx, start.y + dy, start.x, start.y); }
        });
        // Keep the remembered screen spot roughly in step (used to re-select by name).
        const p = placed.get(part);
        if (p && !a.back && (code === "KeyX" || code === "KeyY"))
          placed.set(part, { x: Math.min(0.95, Math.max(0.05, p.x + dx * 0.85)), y: Math.min(0.95, Math.max(0.05, p.y + dy * 0.85)) });
        return;
      }
      case "top_view": await tap("KeyM", "m"); return;
      case "frame": await tap("KeyF", "f"); return;
      case "parts": await tap("KeyP", "p"); return;
      default: throw new UserError("Chưa hỗ trợ thao tác: " + a.type);
    }
  }

  async function execute(actions) {
    busy = true; onBusyChange?.(true);
    try { for (const a of actions) await run(a); }
    finally { busy = false; onBusyChange?.(false); }
  }

  // ---------- understanding ----------
  let aiAvailable = false;
  fetch("/api/voice/status", { cache: "no-store" })
    .then(r => r.ok ? r.json() : null)
    .then(j => { aiAvailable = Boolean(j?.ai); ui.setEngine(aiAvailable ? `AI: ${j.model}` : "Bộ hiểu lệnh tại chỗ"); })
    .catch(() => ui.setEngine("Bộ hiểu lệnh tại chỗ"));

  async function askAI(text) {
    const r = await fetch("/api/voice", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text,
        selected: selected == null ? null : partName(selected),
        parts: PARTS.map(p => ({ index: p.index, name: p.name, on_field: placed.has(p.index) })),
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    return j; // { reply, actions }
  }

  async function handle(text) {
    text = (text || "").trim();
    if (!text) return;
    ui.setHeard(text);
    let plan = parseCommand(text), engine = "tại chỗ";
    if (!plan && aiAvailable) {
      ui.setReply("Đang hỏi AI…");
      try {
        const res = await askAI(text);
        const actions = (res.actions || []).filter(a => a && a.type)
          .map(a => ({ ...a, part: Number.isInteger(a.part) && a.part >= 0 ? a.part : null }));
        plan = { actions, reply: res.reply || (actions.length ? describe(actions) : "Mình chưa rõ ý bạn.") };
        engine = "AI";
      } catch (err) {
        console.warn("[voice] AI lỗi:", err);
        ui.setReply("AI không phản hồi (" + err.message + "). Hãy nói lệnh ngắn, ví dụ: \"phóng to đầu rồng\".");
        speak("Mình chưa hiểu lệnh này.");
        return;
      }
    }
    if (!plan) {
      const msg = "Mình chưa hiểu. Thử: \"phóng to đầu rồng\", \"xoay 360 độ\", \"di chuyển sang trái\".";
      ui.setReply(msg); speak("Mình chưa hiểu lệnh này."); return;
    }
    ui.setReply(plan.reply, engine);
    speak(plan.reply);
    console.info("[voice]", engine, text, plan.actions);
    queue = queue.then(() => execute(plan.actions)).catch(err => {
      const msg = err instanceof UserError ? err.message : "Lỗi khi thực hiện: " + err.message;
      ui.setReply(msg); speak(msg); console.warn("[voice]", err);
    });
    return plan;
  }

  // ---------- speech in/out ----------
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null, listening = false, continuous = false;
  function startListening(keepOn = false) {
    if (!SR) { ui.setReply("Trình duyệt này không hỗ trợ nhận giọng nói. Dùng Chrome hoặc Edge, hoặc gõ lệnh vào ô bên dưới."); return; }
    if (listening) { stopListening(); return; }
    continuous = keepOn;
    rec = new SR();
    rec.lang = "vi-VN"; rec.interimResults = false; rec.maxAlternatives = 1; rec.continuous = keepOn;
    rec.onaudiostart = () => { if (listening) ui.setMicActive(true); };
    rec.onaudioend = () => ui.setMicActive(false);
    rec.onresult = e => {
      let finalText = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) finalText += e.results[i][0].transcript;
      }
      if (finalText) handle(finalText);
    };
    rec.onerror = e => {
      ui.setMicActive(false);
      const why = { "not-allowed": "Chưa cho phép micro. Bấm biểu tượng ổ khóa trên thanh địa chỉ để cấp quyền.",
        "no-speech": "Không nghe thấy gì.", "network": "Nhận giọng nói cần Internet (dịch vụ của trình duyệt).",
        "audio-capture": "Không tìm thấy micro." }[e.error] || "Lỗi micro: " + e.error;
      ui.setReply(why);
      if (e.error === "not-allowed" || e.error === "audio-capture") continuous = false;
    };
    rec.onend = () => {
      ui.setMicActive(false);
      listening = false; ui.setListening(false);
      if (continuous) setTimeout(() => continuous && startListening(true), 250);
    };
    rec.start(); listening = true; ui.setListening(true, keepOn);
  }
  function stopListening() { ui.setMicActive(false); continuous = false; try { rec?.stop(); } catch {} listening = false; ui.setListening(false); }

  let viVoice = null;
  function pickVoice() { viVoice = speechSynthesis.getVoices().find(v => /^vi/i.test(v.lang)) || null; }
  if ("speechSynthesis" in window) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }
  function speak(text) {
    if (!ui.speakEnabled() || !("speechSynthesis" in window)) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "vi-VN"; if (viVoice) u.voice = viVoice; u.rate = 1.05;
    speechSynthesis.speak(u);
  }

  return {
    handle, startListening, stopListening,
    get busy() { return busy; },
    // Called by app.js when a part is placed another way (Parts list / hand drag from tray).
    notePlaced(part, pos = TRAY_PART_SPOTS) { placed.set(part, { ...pos }); selected = part; },
    supported: Boolean(SR),
  };
}

class UserError extends Error {}
export { describeOne };
