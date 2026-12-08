/**
 * Deep UnitySceneHost adapter satisfying the SceneHost seam.
 * Owns UnityHostBridge, synthetic Parts Tray mouse, placed-part tracking, and Voice action synthesis.
 */
import { createPartsMouse, extendLeftReach } from "./synthetic-mouse.js";
import { createUnityCanvasInput } from "./unity-canvas-input.js";

const ROTATE_STEP = 15; // Q/E = 15°
const SCALE_STEP = 5;   // S + '+/-' = ±5%
const TRAY_PART_SPOTS = Object.freeze({ x: 0.5, y: 0.5 });

export class SceneActionError extends Error {
  constructor(message) {
    super(message);
    this.name = "SceneActionError";
  }
}

export class UnitySceneHost {
  /**
   * @param {{
   *   bridge: import("./unity-bridge.js").UnityHostBridge,
   *   canvasEl: HTMLCanvasElement,
   *   partsMouse?: ReturnType<typeof createPartsMouse>,
   *   canvasInput?: ReturnType<typeof createUnityCanvasInput>,
   *   sleep?: (ms: number) => Promise<void>
   * }} opts
   */
  constructor({ bridge, canvasEl, partsMouse, canvasInput, sleep }) {
    this.kind = "unity";
    this.capabilities = Object.freeze({
      partsTray: true,
      progressiveReload: false,
      fullscreen: true,
    });
    this.bridge = bridge;
    this.canvasEl = canvasEl;
    this.partsMouse = partsMouse ?? createPartsMouse(canvasEl);
    this.canvasInput = canvasInput ?? createUnityCanvasInput(canvasEl, { sleep });
    this.sleep = sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));

    this.placed = new Map();
    this.selected = null;
    this._partsKeyPending = false;
  }

  /**
   * @param {(progress: number) => void} [onProgress]
   * @returns {Promise<boolean>}
   */
  async boot(onProgress) {
    return this.bridge.tryBoot(this.canvasEl, onProgress);
  }

  /** @param {"mouse" | "camera" | "glove"} src */
  setControlSource(src) {
    this.bridge.setControlMode(src);
  }

  /** @param {number} x @param {number} y */
  sendPointer(x, y) {
    this.bridge.sendPointer(x, y);
  }

  /** @param {Object} ev */
  sendCommand(ev) {
    this.bridge.sendCommand(ev);
  }

  /** @param {"MOVE" | "ROTATE" | "SCALE"} mode */
  setToolMode(mode) {
    this.bridge.sendCommand({ source: "mouse", action: "SWITCH_MODE", gesture: mode });
  }

  /** @param {string} [source] */
  reset(source = "mouse") {
    this.placed.clear();
    this.selected = null;
    this.bridge.sendCommand({ source, action: "RESET" });
  }

  reloadStages() {
    // Unity WebGL manages its own progressive bundles internally.
  }

  /**
   * @param {number} index
   */
  placePart(index) {
    this.bridge.instance?.SendMessage("Part Tray", "PlaceAtCentre", index);
    this.notePlaced(index);
    this.partsMouse?.close();
    this.canvasEl?.focus?.({ preventScroll: true });
  }

  /**
   * @param {number} partIndex
   * @param {{ x: number, y: number }} [pos]
   */
  notePlaced(partIndex, pos = TRAY_PART_SPOTS) {
    this.placed.set(partIndex, { ...pos });
    this.selected = partIndex;
  }

  async togglePartsTray() {
    if (this._partsKeyPending || !this.partsMouse) return;
    this._partsKeyPending = true;
    try {
      this.partsMouse.toggle();
      this.canvasEl?.focus?.({ preventScroll: true });
      await this.canvasInput.tapKey("KeyP", "p");
    } finally {
      this._partsKeyPending = false;
    }
  }

  /**
   * @param {Object} res
   * @param {number[] | null} pointer
   */
  handleCameraTray(res, pointer) {
    const trayPointer = extendLeftReach(pointer);
    const tray = this.partsMouse
      ? this.partsMouse.update(res, trayPointer)
      : { consumed: false };
    return { ...tray, pointer: trayPointer };
  }

  cancelTransientInput() {
    this.partsMouse?.cancel();
  }

  setTheme() {}

  setEnvironment() {}

  /** @param {boolean} paused */
  setPaused(paused) {
    if (paused) this.cancelTransientInput();
  }

  /** @param {number[]} pointer */
  pointAt(pointer) {
    return this.partsMouse?.pointAt(pointer) ?? null;
  }

  /**
   * @param {Object} action
   * @param {{ getControlMode?: () => string }} [ctx]
   */
  async performVoiceAction(action, ctx = {}) {
    const getControlMode = ctx.getControlMode ?? (() => "mouse");
    const withMouse = async (fn) => {
      const mode = getControlMode();
      if (mode === "mouse") return fn();
      this.bridge.setControlMode("mouse");
      await this.sleep(this.canvasInput.frames(3));
      try {
        return await fn();
      } finally {
        await this.sleep(this.canvasInput.frames(2));
        this.bridge.setControlMode(mode);
      }
    };

    const ensureSelected = async (part) => {
      if (part == null) {
        if (this.selected == null && this.placed.size === 0) {
          throw new SceneActionError('Chưa có chi tiết nào trên sân. Hãy nói ví dụ: "đặt đầu rồng".');
        }
        return this.selected;
      }
      if (!this.placed.has(part)) {
        this.bridge.instance?.SendMessage("Part Tray", "PlaceAtCentre", part);
        this.notePlaced(part);
        await this.sleep(500);
        return part;
      }
      if (this.selected !== part) {
        await withMouse(() => this.canvasInput.rightClick(this.placed.get(part)));
        this.selected = part;
      }
      return part;
    };

    switch (action.type) {
      case "none":
        return;
      case "place":
      case "select":
        await ensureSelected(action.part);
        return;
      case "deselect":
        await withMouse(() => this.canvasInput.rightClick({ x: 0.93, y: 0.12 }));
        this.selected = null;
        return;
      case "rotate": {
        await ensureSelected(action.part);
        const presses = Math.max(1, Math.round(action.amount / ROTATE_STEP));
        const [code, k] = action.direction === "ccw" ? ["KeyQ", "q"] : ["KeyE", "e"];
        for (let i = 0; i < presses; i++) await this.canvasInput.tapKey(code, k);
        return;
      }
      case "scale": {
        await ensureSelected(action.part);
        const presses = Math.max(1, Math.round(action.amount / SCALE_STEP));
        const [code, k] = action.direction === "down" ? ["NumpadSubtract", "-"] : ["NumpadAdd", "+"];
        await this.canvasInput.holdKey("KeyS", "s", async () => {
          for (let i = 0; i < presses; i++) await this.canvasInput.tapKey(code, k);
        });
        return;
      }
      case "reset_size":
        await ensureSelected(action.part);
        await this.canvasInput.tapKey("Backspace", "Backspace");
        return;
      case "move": {
        const part = await ensureSelected(action.part);
        const d = Math.max(0.03, (action.amount || 12) / 100) * 1.8;
        const plan = {
          right: ["KeyX", "x", d, 0],
          left: ["KeyX", "x", -d, 0],
          up: ["KeyY", "y", 0, -d],
          down: ["KeyY", "y", 0, d],
          far: ["KeyZ", "z", 0, -d],
          near: ["KeyZ", "z", 0, d],
        }[action.direction] || ["KeyX", "x", d, 0];
        const [code, k, dx, dy] = plan;
        const start = dx ? { x: 0.5 - dx / 2, y: 0.18 } : { x: 0.17, y: 0.5 - dy / 2 };
        const axisDrag = (sx, sy, ex, ey) =>
          this.canvasInput.holdKey(code, k, () => this.canvasInput.drag({ x: sx, y: sy }, { x: ex, y: ey }));
        await withMouse(async () => {
          await axisDrag(start.x, start.y, start.x + dx, start.y + dy);
          if (action.back) {
            await this.sleep(200);
            await axisDrag(start.x + dx, start.y + dy, start.x, start.y);
          }
        });
        const p = this.placed.get(part);
        if (p && !action.back && (code === "KeyX" || code === "KeyY")) {
          this.placed.set(part, {
            x: Math.min(0.95, Math.max(0.05, p.x + dx * 0.85)),
            y: Math.min(0.95, Math.max(0.05, p.y + dy * 0.85)),
          });
        }
        return;
      }
      case "top_view":
        await this.canvasInput.tapKey("KeyM", "m");
        return;
      case "frame":
        await this.canvasInput.tapKey("KeyF", "f");
        return;
      case "parts":
        await this.togglePartsTray();
        return;
      default:
        throw new SceneActionError("Chưa hỗ trợ thao tác: " + action.type);
    }
  }
}
