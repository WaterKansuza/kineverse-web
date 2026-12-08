/**
 * Dual-theme state model (Architectural Drafting Light / Warm Carbon Graphite Dark)
 * + DOM binder persisting preference under localStorage["spacemotion.theme"].
 */

export const THEME_STORAGE_KEY = "spacemotion.theme";
export const VALID_THEMES = Object.freeze(["light", "dark"]);

export class ThemeModel {
  /** @param {{ initialTheme?: string }} [opts] */
  constructor({ initialTheme = "light" } = {}) {
    this._theme = VALID_THEMES.includes(initialTheme) ? initialTheme : "light";
  }

  /** @returns {"light" | "dark"} */
  get theme() {
    return this._theme;
  }

  /** @param {string} next @returns {boolean} */
  setTheme(next) {
    if (!VALID_THEMES.includes(next)) return false;
    this._theme = next;
    return true;
  }

  /** @returns {"light" | "dark"} */
  toggle() {
    this._theme = this._theme === "dark" ? "light" : "dark";
    return this._theme;
  }
}

function readStoredTheme(storage) {
  try {
    const val = storage?.getItem?.(THEME_STORAGE_KEY) ?? storage?.getItem?.("kineverse.theme");
    return VALID_THEMES.includes(val) ? val : "light";
  } catch {
    return "light";
  }
}

function writeStoredTheme(storage, theme) {
  try {
    storage?.setItem?.(THEME_STORAGE_KEY, theme);
  } catch {}
}

/**
 * @param {{
 *   toggleBtn: HTMLElement | null,
 *   rootEl?: HTMLElement | null,
 *   storage?: Storage | null,
 *   onChange?: ((theme: "light" | "dark") => void) | null,
 * }} opts
 */
export function bindThemeToggle({
  toggleBtn,
  rootEl = typeof document !== "undefined" ? document.documentElement : null,
  storage = typeof window !== "undefined" ? window.localStorage : null,
  onChange = null,
}) {
  const model = new ThemeModel({ initialTheme: readStoredTheme(storage) });

  function sync() {
    const theme = model.theme;
    if (rootEl) {
      if (rootEl.dataset) rootEl.dataset.theme = theme;
      if (rootEl.style) rootEl.style.colorScheme = theme;
    }
    if (toggleBtn) {
      const isDark = theme === "dark";
      const label = isDark ? "Chuyển sang giao diện sáng" : "Chuyển sang giao diện tối";
      toggleBtn.setAttribute?.("aria-pressed", String(isDark));
      toggleBtn.setAttribute?.("aria-label", label);
      toggleBtn.title = label;
      const labelEl = toggleBtn.querySelector?.(".btn-label");
      if (labelEl) {
        labelEl.textContent = isDark ? "Tối" : "Sáng";
      }
    }
  }

  function setTheme(next) {
    if (!model.setTheme(next)) return false;
    writeStoredTheme(storage, model.theme);
    sync();
    onChange?.(model.theme);
    return true;
  }

  function toggle() {
    model.toggle();
    writeStoredTheme(storage, model.theme);
    sync();
    onChange?.(model.theme);
    return model.theme;
  }

  toggleBtn?.addEventListener?.("click", toggle);
  sync();

  return {
    model,
    setTheme,
    toggle,
    get theme() {
      return model.theme;
    },
  };
}
