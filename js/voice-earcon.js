/**
 * Zero-latency Web Audio micro-earcon synthesizer for voice control feedback.
 * Synthesizes subtle sine chimes locally (no network, no assets) and honors the mute toggle.
 */

/**
 * @param {{
 *   AudioContextCtor?: typeof AudioContext | null,
 *   enabledFn?: () => boolean,
 * }} [opts]
 */
export function createVoiceEarcon(opts = {}) {
  const AudioContextCtor =
    opts.AudioContextCtor !== undefined
      ? opts.AudioContextCtor
      : typeof window !== "undefined"
        ? window.AudioContext || window.webkitAudioContext || null
        : null;
  const enabledFn = opts.enabledFn ?? (() => true);

  let ctx = null;

  function ensureContext() {
    if (!AudioContextCtor) return null;
    if (!ctx) {
      try {
        ctx = new AudioContextCtor();
      } catch {
        return null;
      }
    }
    if (ctx.state === "suspended" && typeof ctx.resume === "function") {
      try {
        void ctx.resume()?.catch?.(() => {});
      } catch {}
    }
    return ctx;
  }

  function playTones(tones) {
    if (enabledFn?.() === false) return false;
    const ac = ensureContext();
    if (!ac || typeof ac.createOscillator !== "function" || typeof ac.createGain !== "function") {
      return false;
    }
    try {
      const baseTime = typeof ac.currentTime === "number" ? ac.currentTime : 0;
      for (const { freq, offset = 0, duration = 0.05, gain = 0.04 } of tones) {
        const osc = ac.createOscillator();
        const amp = ac.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, baseTime + offset);

        const startAt = baseTime + offset;
        const endAt = startAt + duration;
        amp.gain.setValueAtTime(0.0001, startAt);
        amp.gain.exponentialRampToValueAtTime(gain, startAt + Math.min(0.01, duration * 0.25));
        amp.gain.exponentialRampToValueAtTime(0.0001, endAt);

        osc.connect(amp);
        amp.connect(ac.destination);
        osc.start(startAt);
        osc.stop(endAt + 0.005);
      }
      return true;
    } catch {
      return false;
    }
  }

  function playStart() {
    return playTones([
      { freq: 587, offset: 0, duration: 0.035, gain: 0.045 },
      { freq: 784, offset: 0.035, duration: 0.04, gain: 0.045 },
    ]);
  }

  function playCommit() {
    return playTones([
      { freq: 880, offset: 0, duration: 0.065, gain: 0.04 },
    ]);
  }

  function playError() {
    return playTones([
      { freq: 300, offset: 0, duration: 0.045, gain: 0.04 },
      { freq: 240, offset: 0.045, duration: 0.055, gain: 0.04 },
    ]);
  }

  function play(kind) {
    if (kind === "start") return playStart();
    if (kind === "commit") return playCommit();
    if (kind === "error") return playError();
    return false;
  }

  return {
    playStart,
    playCommit,
    playError,
    play,
  };
}
