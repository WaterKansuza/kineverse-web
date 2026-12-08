export const FULLSCREEN_KEY = { code: "KeyM", ctrl: true };
export const UNITY_ASPECT = 16 / 10;

export function bindFullscreen({ frame, canvas, button, preview, onResize }) {
  const originalParent = preview.parentElement;
  const originalNext = preview.nextSibling;
  let expanded = false;
  let pending = false;

  function fit() {
    if (expanded) {
      const { width, height } = frame.getBoundingClientRect();
      const fittedWidth = Math.min(width, height * UNITY_ASPECT);
      canvas.style.width = fittedWidth + "px";
      canvas.style.height = fittedWidth / UNITY_ASPECT + "px";
    } else {
      canvas.style.removeProperty("width");
      canvas.style.removeProperty("height");
    }
    onResize();
  }

  function setExpanded(value) {
    expanded = value;
    document.body.classList.toggle("unity-expanded", value);
    button.setAttribute("aria-pressed", String(value));
    const labelEl = button.querySelector?.(".btn-label");
    if (labelEl) labelEl.textContent = value ? "Thu nhỏ" : "Toàn màn hình";
    else button.textContent = value ? "Thoát toàn màn hình" : "Toàn màn hình";
    if (value) frame.append(preview);
    else originalParent.insertBefore(preview, originalNext);
    fit();
    canvas.focus({ preventScroll: true });
  }

  async function toggle() {
    if (pending) return;
    pending = true;
    try {
      if (expanded) {
        if (document.fullscreenElement === frame) await document.exitFullscreen();
        else setExpanded(false);
        return;
      }
      setExpanded(true);
      try {
        await frame.requestFullscreen?.();
      } catch (error) {
        console.info("[fullscreen] Dùng chế độ lấp đầy cửa sổ.", error.message);
      }
    } finally {
      pending = false;
    }
  }

  button.addEventListener("click", () => void toggle());
  window.addEventListener("keydown", event => {
    const shortcut = event.code === FULLSCREEN_KEY.code &&
      event.ctrlKey === FULLSCREEN_KEY.ctrl && !event.altKey && !event.shiftKey && !event.metaKey;
    const exitFallback = expanded && !document.fullscreenElement && event.key === "Escape";
    if (!shortcut && !exitFallback) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.repeat) void toggle();
  }, true);
  document.addEventListener("fullscreenchange", () => {
    if (expanded && document.fullscreenElement !== frame) setExpanded(false);
    else fit();
  });
  window.addEventListener("resize", fit);
  new ResizeObserver(fit).observe(frame);
}
