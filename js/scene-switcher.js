/**
 * Swappable SceneHost proxy enabling instant runtime switching between
 * Unity WebGL and Three.js without reloading the page, plus localStorage persistence.
 */

export const ENGINE_STORAGE_KEY = "spacemotion.engine";
export const THREE_ENV_STORAGE_KEY = "spacemotion.threeEnv";
export const VALID_ENGINES = Object.freeze(["unity", "three"]);
export const THREE_ENVIRONMENTS = Object.freeze([
  { id: "lab", label: "Bàn Lab" },
  { id: "river", label: "Bờ Sông Hàn" },
  { id: "studio", label: "Bệ Studio" },
]);

const VALID_ENV_IDS = new Set(THREE_ENVIRONMENTS.map((e) => e.id));

/** @param {Storage | null | undefined} storage @returns {"unity" | "three"} */
export function readStoredEngine(storage) {
  try {
    const val = storage?.getItem?.(ENGINE_STORAGE_KEY) ?? storage?.getItem?.("kineverse.engine");
    return val === "three" || val === "unity" ? val : "unity";
  } catch {
    return "unity";
  }
}

/** @param {Storage | null | undefined} storage @param {string} engine */
export function writeStoredEngine(storage, engine) {
  if (!VALID_ENGINES.includes(engine)) return;
  try {
    storage?.setItem?.(ENGINE_STORAGE_KEY, engine);
  } catch {}
}

/** @param {Storage | null | undefined} storage @returns {"lab" | "river" | "studio"} */
export function readStoredThreeEnv(storage) {
  try {
    const val = storage?.getItem?.(THREE_ENV_STORAGE_KEY) ?? storage?.getItem?.("kineverse.threeEnv");
    return VALID_ENV_IDS.has(val) ? val : "lab";
  } catch {
    return "lab";
  }
}

/** @param {Storage | null | undefined} storage @param {string} envId */
export function writeStoredThreeEnv(storage, envId) {
  if (!VALID_ENV_IDS.has(envId)) return;
  try {
    storage?.setItem?.(THREE_ENV_STORAGE_KEY, envId);
  } catch {}
}

export class SceneHostSwitcher {
  /** @param {{ initialHost: any }} opts */
  constructor({ initialHost }) {
    this._host = initialHost;
  }

  get activeHost() {
    return this._host;
  }

  get kind() {
    return this._host?.kind ?? "three";
  }

  get capabilities() {
    return (
      this._host?.capabilities ??
      Object.freeze({ partsTray: false, progressiveReload: false, fullscreen: false })
    );
  }

  get selected() {
    return this._host?.selected ?? null;
  }

  get placed() {
    return this._host?.placed;
  }

  /** @param {any} nextHost @returns {boolean} */
  setHost(nextHost) {
    if (!nextHost || nextHost === this._host) return false;
    this._host?.cancelTransientInput?.();
    this._host?.setPaused?.(true);
    this._host = nextHost;
    this._host?.setPaused?.(false);
    return true;
  }

  setControlSource(src) {
    this._host?.setControlSource?.(src);
  }

  sendPointer(x, y) {
    this._host?.sendPointer?.(x, y);
  }

  sendCommand(ev) {
    this._host?.sendCommand?.(ev);
  }

  setToolMode(mode) {
    this._host?.setToolMode?.(mode);
  }

  reset(source) {
    this._host?.reset?.(source);
  }

  reloadStages() {
    this._host?.reloadStages?.();
  }

  placePart(index) {
    return this._host?.placePart?.(index);
  }

  notePlaced(partIndex, pos) {
    this._host?.notePlaced?.(partIndex, pos);
  }

  async togglePartsTray() {
    return this._host?.togglePartsTray?.();
  }

  handleCameraTray(res, pointer) {
    return this._host?.handleCameraTray?.(res, pointer) ?? { consumed: false, pointer };
  }

  cancelTransientInput() {
    this._host?.cancelTransientInput?.();
  }

  pointAt(pointer) {
    return this._host?.pointAt?.(pointer) ?? null;
  }

  async performVoiceAction(action, ctx) {
    return this._host?.performVoiceAction?.(action, ctx);
  }

  setTheme(theme) {
    this._host?.setTheme?.(theme);
  }

  setEnvironment(envId) {
    this._host?.setEnvironment?.(envId);
  }
}
