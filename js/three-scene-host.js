/**
 * Deep ThreeSceneHost adapter wrapping DragonScene3D behind the unified SceneHost seam.
 * Uses dependency injection so tests can exercise ThreeSceneHost in Node without loading Three.js.
 */
import { partByIndex } from "./parts-catalog.js";
import { SceneActionError } from "./unity-scene-host.js";

export class ThreeSceneHost {
  /**
   * @param {import("./scene-dragon.js").DragonScene3D} scene3d
   * @param {HTMLElement | null} [containerEl]
   */
  constructor(scene3d, containerEl = null) {
    this.kind = "three";
    this.capabilities = Object.freeze({
      partsTray: false,
      progressiveReload: true,
      fullscreen: false,
    });
    this.scene = scene3d;
    this.containerEl = containerEl ?? scene3d?.container ?? null;
    this._topView = false;
  }

  /** @param {"light" | "dark"} theme */
  setTheme(theme) {
    this.scene.setTheme?.(theme);
  }

  /** @param {"lab" | "river" | "studio"} envId */
  setEnvironment(envId) {
    this.scene.setEnvironment?.(envId);
  }

  /** @param {boolean} paused */
  setPaused(paused) {
    this.scene.setPaused?.(paused);
  }

  /** @param {"mouse" | "camera" | "glove"} src */
  setControlSource(src) {
    this.scene.setControlSource(src);
  }

  /** @param {number} x @param {number} y */
  sendPointer(x, y) {
    this.scene.pointerNorm = { x, y };
  }

  /** @param {Object} ev */
  sendCommand(ev) {
    this.scene.handleAiCommand(ev);
  }

  /** @param {"MOVE" | "ROTATE" | "SCALE"} mode */
  setToolMode(mode) {
    this.scene.setToolMode(mode);
  }

  reset() {
    this.scene.resetAssembly();
  }

  reloadStages() {
    this.scene.reloadProgressive();
  }

  /** @param {number} index */
  placePart(index) {
    const spec = partByIndex(index);
    if (!spec) return null;
    const entry = this.scene.pieces?.find((p) => p.spec?.id === spec.threePieceId);
    if (!entry) return null;
    this.scene._selectPiece?.(entry);
    return entry;
  }

  notePlaced() {}

  async togglePartsTray() {}

  /** @param {Object} _res @param {number[] | null} pointer */
  handleCameraTray(_res, pointer) {
    return { consumed: false, pointer };
  }

  cancelTransientInput() {}

  /** @param {number[]} pointer */
  pointAt(pointer) {
    if (!pointer || !this.containerEl?.getBoundingClientRect) return null;
    const rect = this.containerEl.getBoundingClientRect();
    return {
      x: rect.left + pointer[0] * rect.width,
      y: rect.top + pointer[1] * rect.height,
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    };
  }

  /** @param {Object} action */
  async performVoiceAction(action) {
    const pickTarget = (partIdx) => {
      if (partIdx != null) {
        const entry = this.placePart(partIdx);
        if (!entry) throw new SceneActionError("Chi tiết chưa tải xong trong cảnh 3D.");
        return entry;
      }
      if (!this.scene.selected) {
        throw new SceneActionError('Chưa chọn chi tiết nào. Hãy nói ví dụ: "chọn đầu rồng".');
      }
      return this.scene.selected;
    };

    switch (action.type) {
      case "none":
      case "parts":
        return;
      case "place":
      case "select":
        pickTarget(action.part);
        return;
      case "deselect":
        this.scene._selectPiece?.(null);
        return;
      case "rotate": {
        const target = pickTarget(action.part);
        const sign = action.direction === "ccw" ? 1 : -1;
        target.mesh.rotation.y += sign * ((action.amount || 90) * Math.PI) / 180;
        return;
      }
      case "scale": {
        const target = pickTarget(action.part);
        const delta = (action.amount || 25) / 100;
        const factor = action.direction === "down" ? 1 - delta : 1 + delta;
        const next = Math.max(0.5, Math.min(1.8, target.mesh.scale.x * factor));
        target.mesh.scale.setScalar(next);
        return;
      }
      case "reset_size": {
        const target = pickTarget(action.part);
        target.mesh.scale.setScalar(1);
        return;
      }
      case "move": {
        const target = pickTarget(action.part);
        const step = Math.max(0.15, ((action.amount || 12) / 100) * 2.5);
        const delta = {
          left: [-step, 0, 0],
          right: [step, 0, 0],
          up: [0, step, 0],
          down: [0, -step, 0],
          far: [0, 0, -step],
          near: [0, 0, step],
        }[action.direction] || [step, 0, 0];
        if (!action.back) {
          target.mesh.position.x += delta[0];
          target.mesh.position.y = Math.max(0.15, target.mesh.position.y + delta[1]);
          target.mesh.position.z += delta[2];
        }
        return;
      }
      case "top_view":
        this._topView = !this._topView;
        if (this.scene.camera?.position?.set) {
          if (this._topView) this.scene.camera.position.set(0, 7.2, 0.01);
          else this.scene.camera.position.set(0, 3.6, 5.4);
          this.scene.controls?.update?.();
        }
        return;
      case "frame":
        this._topView = false;
        this.scene.camera?.position?.set?.(0, 3.6, 5.4);
        this.scene.controls?.target?.set?.(0, 0.8, 0);
        this.scene.controls?.update?.();
        return;
      default:
        throw new SceneActionError("Chưa hỗ trợ thao tác: " + action.type);
    }
  }
}
