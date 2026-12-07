/**
 * DOM-free LabController module: arbitrates Control Source, Voice Session priority,
 * SceneHost dispatch, and experiment telemetry.
 */
import { PARTS } from "./parts-catalog.js";

const VALID_SOURCES = new Set(["mouse", "camera", "glove"]);

export class LabController {
  /**
   * @param {{
   *   sceneHost: any,
   *   cameraCtrl?: { stop?: () => void } | null,
   *   gloveCtrl?: any | null,
   *   onUiUpdate?: (patch: Object) => void,
   * }} opts
   */
  constructor({ sceneHost, cameraCtrl = null, gloveCtrl = null, onUiUpdate = null }) {
    this.sceneHost = sceneHost;
    this.cameraCtrl = cameraCtrl;
    this.gloveCtrl = gloveCtrl;
    this.onUiUpdate = onUiUpdate;

    this.source = "mouse";
    this.toolMode = "MOVE";
    this.voiceBusy = false;
    this.computeSamplesUs = [];
    this.snapped = 0;
    this.total = PARTS.length;
  }

  /** @param {boolean} busy */
  setVoiceBusy(busy) {
    this.voiceBusy = Boolean(busy);
    this.onUiUpdate?.({ voiceBusy: this.voiceBusy, source: this.source });
  }

  /** @param {"mouse" | "camera" | "glove"} next */
  setSource(next) {
    if (!VALID_SOURCES.has(next)) return false;
    if (this.source === "camera" && next !== "camera") {
      this.sceneHost.sendCommand({ source: "camera", action: "RELEASE" });
      this.sceneHost.cancelTransientInput?.();
      this.cameraCtrl?.stop?.();
    }
    this.source = next;
    this.sceneHost.setControlSource(next);
    this.onUiUpdate?.({ source: next });
    return true;
  }

  /**
   * @param {Object} res
   * @param {{
   *   dwellOverParts?: boolean,
   *   checkDwell?: (rawPtr: number[] | null, hostPtr: number[] | null) => boolean,
   *   onTrayConsumed?: (tray: Object) => void,
   * }} [opts]
   */
  handleCameraResult(res, opts = {}) {
    if (typeof res?.elapsedUs === "number") {
      this.computeSamplesUs.push(res.elapsedUs);
      if (this.computeSamplesUs.length > 60) this.computeSamplesUs.shift();
    }

    if (this.source !== "camera" || this.voiceBusy) {
      return { forwarded: false, tray: { consumed: false } };
    }

    const pointer = res.raw === "NO_HAND" ? null : res.pointer;
    const tray = this.sceneHost.handleCameraTray
      ? this.sceneHost.handleCameraTray(res, pointer)
      : { consumed: false, pointer };

    if (tray.consumed) {
      opts.onTrayConsumed?.(tray);
      return { forwarded: false, tray };
    }

    const activePtr = tray.pointer ?? pointer;
    const dwellOverParts = opts.checkDwell
      ? Boolean(opts.checkDwell(pointer, activePtr))
      : Boolean(opts.dwellOverParts);

    if (activePtr && !dwellOverParts) {
      this.sceneHost.sendPointer(activePtr[0], activePtr[1]);
    }

    for (const ev of res.events || []) {
      if (dwellOverParts && ev.action !== "RELEASE" && ev.action !== "CANCEL") continue;
      this.sceneHost.sendCommand({ source: "camera", ...ev });
    }

    return { forwarded: true, tray };
  }

  /** @param {Object} ev */
  handleGloveEvent(ev) {
    if (this.source !== "glove" || this.voiceBusy) return false;
    this.sceneHost.sendCommand(ev);
    return true;
  }

  /** @param {"MOVE" | "ROTATE" | "SCALE"} mode */
  setToolMode(mode) {
    this.toolMode = mode;
    this.sceneHost.setToolMode(mode);
    this.onUiUpdate?.({ toolMode: mode });
  }

  reset() {
    this.sceneHost.reset(this.source);
  }

  reloadStages() {
    this.sceneHost.reloadStages?.();
  }

  /** @param {number} index */
  placePart(index) {
    this.sceneHost.placePart?.(index);
  }

  async togglePartsTray() {
    await this.sceneHost.togglePartsTray?.();
  }

  cancelTransientInput() {
    this.sceneHost.cancelTransientInput?.();
  }

  /** @param {{ snapped?: number, total?: number }} info */
  updateProgress(info) {
    if (typeof info?.snapped === "number") this.snapped = info.snapped;
    if (typeof info?.total === "number") this.total = info.total;
  }

  /**
   * @param {{ engine?: string, nowIso?: string }} [opts]
   */
  buildTelemetryPayload({ engine = "unknown", nowIso = new Date().toISOString() } = {}) {
    const meanUs =
      this.computeSamplesUs.length > 0
        ? this.computeSamplesUs.reduce((a, b) => a + b, 0) / this.computeSamplesUs.length
        : 0;
    return {
      source: this.source,
      engine,
      completedSteps: this.snapped,
      totalSteps: this.total,
      meanComputeUs: +meanUs.toFixed(2),
      exportedAt: nowIso,
    };
  }
}
