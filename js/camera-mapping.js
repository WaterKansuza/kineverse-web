/**
 * Camera Active Zone & Sensitivity Mapping:
 * Co vùng hoạt động hiệu dụng vào khung giữa của camera (Active Zone) rồi ánh xạ tuyến tính
 * ra trọn vẹn 4 mép [0..1] x [0..1] của web, giúp đưa tay tới gần mép camera là con trỏ
 * đã chạm sát mép web mà không bị mất tracking.
 */

export const CAMERA_SENSITIVITY_KEY = "kineverse.camera.sensitivity";
export const DEFAULT_CAMERA_SENSITIVITY = 1.35;
export const MIN_CAMERA_SENSITIVITY = 1.0;
export const MAX_CAMERA_SENSITIVITY = 2.0;

/** @param {unknown} value */
export function clampSensitivity(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_CAMERA_SENSITIVITY;
  return Math.max(MIN_CAMERA_SENSITIVITY, Math.min(MAX_CAMERA_SENSITIVITY, n));
}

/**
 * Margin on each of the 4 camera edges (left, right, top, bottom) in normalized [0..0.25].
 * @param {number} sensitivity
 */
export function computeActiveZoneMargin(sensitivity) {
  const s = clampSensitivity(sensitivity);
  return 0.5 * (1 - 1 / s);
}

/**
 * Remaps a normalized axis coordinate [0..1] around center 0.5 using sensitivity, clamped to [0..1].
 * @param {number} value
 * @param {number} sensitivity
 */
export function remapAxis(value, sensitivity) {
  const s = clampSensitivity(sensitivity);
  const v = Number(value);
  if (!Number.isFinite(v)) return 0.5;
  return Math.max(0, Math.min(1, 0.5 + (v - 0.5) * s));
}

/**
 * @param {number[] | null | undefined} ptr
 * @param {number} sensitivity
 */
export function remapPointerArray(ptr, sensitivity) {
  if (!Array.isArray(ptr) || ptr.length < 2) return null;
  const s = clampSensitivity(sensitivity);
  return [remapAxis(ptr[0], s), remapAxis(ptr[1], s), ptr[2] ?? 0];
}

/**
 * @param {{ x: number, y: number, z?: number } | null | undefined} pos
 * @param {number} sensitivity
 */
export function remapPositionObj(pos, sensitivity) {
  if (!pos || typeof pos !== "object") return pos;
  const s = clampSensitivity(sensitivity);
  return {
    x: remapAxis(pos.x, s),
    y: remapAxis(pos.y, s),
    z: pos.z ?? 0,
  };
}

/**
 * Remaps pointer coordinates and drag deltas in a GestureCore result while preserving
 * raw_* pointers so the camera preview overlay aligns with the real fingertip.
 * @param {Object} res
 * @param {number} sensitivity
 */
export function remapCameraResult(res, sensitivity) {
  if (!res || typeof res !== "object") return res;
  const s = clampSensitivity(sensitivity);
  const rawPointer = res.pointer ? [...res.pointer] : null;
  const rawPrimary = res.primary_pointer ? [...res.primary_pointer] : null;
  const rawSecondary = res.secondary_pointer ? [...res.secondary_pointer] : null;

  const events = Array.isArray(res.events)
    ? res.events.map((ev) => {
        if (!ev || typeof ev !== "object") return ev;
        const next = { ...ev };
        if (ev.position) {
          next.position = remapPositionObj(ev.position, s);
        }
        if (ev.action === "MOVE" && (typeof ev.dx === "number" || typeof ev.dy === "number")) {
          next.dx = +((ev.dx || 0) * s).toFixed(2);
          next.dy = +((ev.dy || 0) * s).toFixed(2);
        }
        return next;
      })
    : [];

  return {
    ...res,
    raw_pointer: rawPointer,
    raw_primary_pointer: rawPrimary,
    raw_secondary_pointer: rawSecondary,
    pointer: remapPointerArray(rawPointer, s),
    primary_pointer: remapPointerArray(rawPrimary, s),
    secondary_pointer: remapPointerArray(rawSecondary, s),
    events,
  };
}

/** @param {Pick<Storage, "getItem"> | null | undefined} storage */
export function readStoredCameraSensitivity(storage) {
  try {
    const raw = storage?.getItem?.(CAMERA_SENSITIVITY_KEY);
    if (raw == null || raw === "") return DEFAULT_CAMERA_SENSITIVITY;
    return clampSensitivity(raw);
  } catch {
    return DEFAULT_CAMERA_SENSITIVITY;
  }
}

/**
 * @param {Pick<Storage, "setItem"> | null | undefined} storage
 * @param {number} value
 */
export function writeStoredCameraSensitivity(storage, value) {
  const clamped = clampSensitivity(value);
  try {
    storage?.setItem?.(CAMERA_SENSITIVITY_KEY, clamped.toFixed(2));
  } catch {}
  return clamped;
}
