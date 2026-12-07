/**
 * Encapsulates synthetic PointerEvent/MouseEvent/KeyboardEvent dispatch into the Unity WebGL canvas.
 */

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {HTMLCanvasElement} canvas
 * @param {{ sleep?: (ms: number) => Promise<void> }} [opts]
 */
export function createUnityCanvasInput(canvas, opts = {}) {
  const sleep = opts.sleep ?? defaultSleep;
  let frameMs = 16;
  let metering = false;
  let lastX = null;
  let lastY = null;

  function ensureFrameMeter() {
    if (metering || typeof requestAnimationFrame !== "function") return;
    metering = true;
    const meter = (prev) => {
      requestAnimationFrame((now) => {
        if (prev) frameMs = frameMs * 0.9 + Math.min(500, now - prev) * 0.1;
        meter(now);
      });
    };
    meter(0);
  }

  function frames(n) {
    return Math.min(600, Math.max(50, n * frameMs));
  }

  function mouse(type, nx, ny, button, buttons) {
    const r = canvas.getBoundingClientRect();
    const x = r.left + nx * r.width;
    const y = r.top + ny * r.height;
    const payload = {
      clientX: x,
      clientY: y,
      button,
      buttons,
      bubbles: true,
      movementX: lastX == null ? 0 : x - lastX,
      movementY: lastY == null ? 0 : y - lastY,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
    };
    if (typeof PointerEvent === "function") {
      canvas.dispatchEvent(new PointerEvent(type.replace("mouse", "pointer"), payload));
    }
    canvas.dispatchEvent(new MouseEvent(type, payload));
    lastX = x;
    lastY = y;
  }

  function dispatchKey(code, k, type) {
    canvas.focus?.({ preventScroll: true });
    window.dispatchEvent(new KeyboardEvent(type, { code, key: k, bubbles: true }));
  }

  async function tapKey(code, k) {
    ensureFrameMeter();
    dispatchKey(code, k, "keydown");
    await sleep(frames(3));
    dispatchKey(code, k, "keyup");
    await sleep(frames(3));
  }

  async function holdKey(code, k, fn) {
    ensureFrameMeter();
    dispatchKey(code, k, "keydown");
    await sleep(frames(4));
    try {
      return await fn();
    } finally {
      dispatchKey(code, k, "keyup");
      await sleep(frames(2));
    }
  }

  async function rightClick(p) {
    ensureFrameMeter();
    mouse("mousemove", p.x, p.y, 0, 0);
    await sleep(40);
    mouse("mousedown", p.x, p.y, 2, 2);
    await sleep(frames(3));
    mouse("mouseup", p.x, p.y, 2, 0);
    await sleep(frames(4));
  }

  async function drag(from, to, steps = 18) {
    ensureFrameMeter();
    const stepMs = frames(2);
    mouse("mousemove", from.x, from.y, 0, 0);
    await sleep(30);
    mouse("mousedown", from.x, from.y, 0, 1);
    await sleep(60);
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      mouse("mousemove", from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t, 0, 1);
      await sleep(stepMs);
    }
    mouse("mouseup", to.x, to.y, 0, 0);
    await sleep(120);
  }

  return {
    frames,
    sleep,
    tapKey,
    holdKey,
    rightClick,
    drag,
  };
}
