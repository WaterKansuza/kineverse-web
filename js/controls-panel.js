/**
 * Docked / Floating Controls Panel state model + DOM binder.
 * Persists pin preference under localStorage["spacemotion.controlsPinned"].
 */

const STORAGE_KEY = "spacemotion.controlsPinned";

export class ControlsPanelModel {
  /** @param {{ initialPinned?: boolean }} [opts] */
  constructor({ initialPinned = false } = {}) {
    this.pinned = Boolean(initialPinned);
    this.open = Boolean(initialPinned);
  }

  /** @returns {boolean} */
  isDocked() {
    return this.open && this.pinned;
  }

  /** @returns {boolean} */
  toggleOpen() {
    this.open = !this.open;
    return this.open;
  }

  close() {
    this.open = false;
  }

  /** @returns {boolean} */
  togglePin() {
    this.pinned = !this.pinned;
    if (this.pinned) this.open = true;
    return this.pinned;
  }

  /** @returns {boolean} true if state changed */
  handleOutsideClick() {
    if (!this.open || this.pinned) return false;
    this.open = false;
    return true;
  }

  /**
   * @param {{ unityExpanded?: boolean }} [opts]
   * @returns {boolean} true if closed
   */
  handleEscape({ unityExpanded = false } = {}) {
    if (!this.open || this.pinned || unityExpanded) return false;
    this.open = false;
    return true;
  }
}

function readStoredPin(storage) {
  try {
    const val = storage?.getItem(STORAGE_KEY) ?? storage?.getItem("kineverse.controlsPinned");
    return val === "1";
  } catch {
    return false;
  }
}

function writeStoredPin(storage, pinned) {
  try {
    storage?.setItem(STORAGE_KEY, pinned ? "1" : "0");
  } catch {}
}

/**
 * @param {{
 *   toggleBtn: HTMLElement | null,
 *   closeBtn: HTMLElement | null,
 *   pinBtn: HTMLElement | null,
 *   popupEl: HTMLElement | null,
 *   bodyEl?: HTMLElement,
 *   storage?: Storage | null,
 *   onLayoutChange?: () => void,
 * }} opts
 */
export function bindControlsPanel({
  toggleBtn,
  closeBtn,
  pinBtn,
  popupEl,
  bodyEl = document.body,
  storage = typeof window !== "undefined" ? window.localStorage : null,
  onLayoutChange = null,
}) {
  const model = new ControlsPanelModel({ initialPinned: readStoredPin(storage) });
  if (!toggleBtn || !popupEl) return { model };

  let lastDocked = null;

  function sync() {
    popupEl.hidden = !model.open;
    toggleBtn.setAttribute("aria-expanded", String(model.open));
    toggleBtn.classList.toggle("active", model.open);

    if (pinBtn) {
      pinBtn.setAttribute("aria-pressed", String(model.pinned));
      pinBtn.classList.toggle("pinned", model.pinned);
      const labelEl = pinBtn.querySelector?.(".btn-label");
      const text = model.pinned ? "Đã ghim" : "Ghim";
      if (labelEl) labelEl.textContent = text;
      else pinBtn.textContent = text;
    }

    const docked = model.isDocked();
    bodyEl.classList.toggle("controls-pinned", docked);
    if (lastDocked !== null && lastDocked !== docked) {
      onLayoutChange?.();
    }
    lastDocked = docked;
  }

  toggleBtn.addEventListener("click", () => {
    model.toggleOpen();
    sync();
  });

  closeBtn?.addEventListener("click", () => {
    model.close();
    sync();
    toggleBtn.focus();
  });

  pinBtn?.addEventListener("click", () => {
    const pinned = model.togglePin();
    writeStoredPin(storage, pinned);
    sync();
  });

  document.addEventListener("pointerdown", (e) => {
    if (
      model.open &&
      !popupEl.contains(e.target) &&
      !toggleBtn.contains(e.target) &&
      model.handleOutsideClick()
    ) {
      sync();
    }
  });

  window.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Escape") return;
      const unityExpanded = bodyEl.classList.contains("unity-expanded");
      if (model.handleEscape({ unityExpanded })) {
        e.preventDefault();
        e.stopImmediatePropagation();
        sync();
        toggleBtn.focus();
      }
    },
    true
  );

  sync();
  return { model, sync };
}
