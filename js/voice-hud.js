/**
 * Floating Voice HUD controller & contextual follow-up command suggestions.
 * Displays live listening waves, interim speech, transcribing/executing spinners,
 * and clickable next-command chips over the 3D viewport.
 */

const SUGGESTIONS = Object.freeze({
  error: {
    en: ["Place dragon head", "Scale up dragon head", "Top view"],
    vi: ["Đặt đầu rồng", "Phóng to đầu rồng", "Nhìn từ trên xuống"],
  },
  empty: {
    en: ["Place dragon head", "Top view", "Open parts"],
    vi: ["Đặt đầu rồng", "Nhìn từ trên xuống", "Mở khay"],
  },
  placed: {
    en: ["Scale up", "Rotate 360 degrees", "Move left"],
    vi: ["Phóng to", "Xoay 360 độ", "Di chuyển sang trái"],
  },
  afterScale: {
    en: ["Rotate 360 degrees", "Reset size", "Move left"],
    vi: ["Xoay 360 độ", "Về kích thước ban đầu", "Di chuyển sang trái"],
  },
  afterTransform: {
    en: ["Scale up", "Frame all", "Reset size"],
    vi: ["Phóng to", "Căn khung", "Về kích thước ban đầu"],
  },
  fallback: {
    en: ["Place dragon head", "Scale up dragon head", "Rotate 360 degrees"],
    vi: ["Đặt đầu rồng", "Phóng to đầu rồng", "Xoay 360 độ"],
  },
});

/**
 * @param {{
 *   actions?: Array<{ type?: string }>,
 *   listenLang?: "en" | "vi",
 *   error?: boolean,
 *   hasPlaced?: boolean,
 * }} [opts]
 * @returns {string[]}
 */
export function getFollowupSuggestions({
  actions = [],
  listenLang = "en",
  error = false,
  hasPlaced = false,
} = {}) {
  const lang = listenLang === "vi" ? "vi" : "en";
  if (error) return [...SUGGESTIONS.error[lang]];
  if (!actions || actions.length === 0) {
    return hasPlaced ? [...SUGGESTIONS.placed[lang]] : [...SUGGESTIONS.empty[lang]];
  }
  const lastType = actions[actions.length - 1]?.type;
  if (lastType === "place" || lastType === "select") {
    return [...SUGGESTIONS.placed[lang]];
  }
  if (lastType === "scale") {
    return [...SUGGESTIONS.afterScale[lang]];
  }
  if (lastType === "rotate" || lastType === "move") {
    return [...SUGGESTIONS.afterTransform[lang]];
  }
  return [...SUGGESTIONS.fallback[lang]];
}

const VALID_STATES = new Set([
  "idle",
  "listening",
  "interim",
  "transcribing",
  "executing",
  "done",
  "error",
]);

/**
 * @param {{
 *   rootEl: HTMLElement | null,
 *   statusEl?: HTMLElement | null,
 *   textEl?: HTMLElement | null,
 *   barsEl?: HTMLElement | null,
 *   chipsEl?: HTMLElement | null,
 *   onChipClick?: (cmd: string) => void,
 *   autoHideMs?: number,
 *   chipAutoHideMs?: number,
 * }} opts
 */
export function createVoiceHud({
  rootEl,
  statusEl = null,
  textEl = null,
  barsEl = null,
  chipsEl = null,
  onChipClick = null,
  autoHideMs = 2600,
  chipAutoHideMs = 4500,
}) {
  let hideTimer = null;
  let currentState = "idle";
  let lastHideDelay = autoHideMs;
  let hovered = false;

  function clearHideTimer() {
    if (hideTimer != null) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
  }

  function scheduleHide(delay) {
    clearHideTimer();
    lastHideDelay = delay;
    if (hovered) return;
    hideTimer = setTimeout(() => {
      hideTimer = null;
      hide();
    }, delay);
  }

  function onPointerEnter() {
    hovered = true;
    clearHideTimer();
  }

  function onPointerLeave() {
    hovered = false;
    if (currentState === "done" || currentState === "error") {
      scheduleHide(lastHideDelay);
    }
  }

  rootEl?.addEventListener?.("pointerenter", onPointerEnter);
  rootEl?.addEventListener?.("pointerleave", onPointerLeave);

  function renderChips(suggestions) {
    if (!chipsEl) return;
    const list = Array.isArray(suggestions) ? suggestions.filter(Boolean) : [];
    if (typeof chipsEl.replaceChildren === "function" && typeof document !== "undefined") {
      const nodes = list.map((cmd) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "voice-hud-chip";
        btn.textContent = cmd;
        btn.onclick = () => onChipClick?.(cmd);
        return btn;
      });
      chipsEl.replaceChildren(...nodes);
    } else if ("_chips" in chipsEl || !chipsEl.replaceChildren) {
      chipsEl._chips = list;
    }
    chipsEl.hidden = list.length === 0;
  }

  function setLevel(level) {
    const clamped = Math.max(0, Math.min(1, Number(level) || 0));
    rootEl?.style?.setProperty?.("--voice-level", String(clamped));
    if (barsEl) {
      barsEl.dataset.active = clamped > 0.05 ? "true" : "false";
    }
  }

  function hide() {
    clearHideTimer();
    currentState = "idle";
    if (!rootEl) return;
    rootEl.hidden = true;
    if (rootEl.dataset) rootEl.dataset.state = "idle";
    setLevel(0);
  }

  function setState(state, { label = "", text = "", suggestions = [], persistent = false } = {}) {
    const nextState = VALID_STATES.has(state) ? state : "idle";
    clearHideTimer();
    currentState = nextState;

    if (!rootEl) return;
    if (nextState === "idle") {
      hide();
      return;
    }

    rootEl.hidden = false;
    if (rootEl.dataset) rootEl.dataset.state = nextState;
    if (statusEl) statusEl.textContent = label;
    if (textEl) {
      textEl.textContent = text;
      textEl.hidden = !text;
    }
    renderChips(suggestions);

    if (!persistent && (nextState === "done" || nextState === "error")) {
      scheduleHide(suggestions.length > 0 ? chipAutoHideMs : autoHideMs);
    }
  }

  function destroy() {
    clearHideTimer();
    rootEl?.removeEventListener?.("pointerenter", onPointerEnter);
    rootEl?.removeEventListener?.("pointerleave", onPointerLeave);
  }

  return {
    setState,
    setLevel,
    hide,
    destroy,
    get state() {
      return currentState;
    },
  };
}
