/**
 * Client-side Vietnamese Text-to-Speech player:
 * - Primary: GET ./api/tts (vi-VN-HoaiMyNeural via edge-tts-universal / Google TTS fallback) with LRU Blob URL cache.
 * - Fallback: browser speechSynthesis (vi-VN voice if installed) when offline or /api/tts is unavailable.
 * - Exposes `isSpeaking` so VoiceSession's mic echo guard mutes self-playback.
 */

const MAX_CACHE_SIZE = 40;

/**
 * @param {{
 *   endpoint?: string,
 *   voice?: string,
 *   fetchFn?: typeof fetch,
 *   AudioCtor?: typeof Audio,
 *   speechSynthesisObj?: SpeechSynthesis | null,
 *   UtteranceCtor?: typeof SpeechSynthesisUtterance | null,
 *   createObjectUrl?: (blob: Blob) => string,
 *   revokeObjectUrl?: (url: string) => void,
 * }} [opts]
 */
export function createVietnameseTts(opts = {}) {
  const endpoint = opts.endpoint ?? "./api/tts";
  const voice = opts.voice ?? "vi-VN-HoaiMyNeural";
  const fetchFn = opts.fetchFn ?? (typeof fetch === "function" ? fetch : null);
  const AudioCtor = opts.AudioCtor ?? (typeof Audio === "function" ? Audio : null);
  const speechSynth =
    opts.speechSynthesisObj !== undefined
      ? opts.speechSynthesisObj
      : typeof window !== "undefined" && "speechSynthesis" in window
        ? window.speechSynthesis
        : null;
  const UtteranceCtor =
    opts.UtteranceCtor !== undefined
      ? opts.UtteranceCtor
      : typeof SpeechSynthesisUtterance === "function"
        ? SpeechSynthesisUtterance
        : null;
  const createObjectUrl =
    opts.createObjectUrl ?? ((blob) => URL.createObjectURL(blob));
  const revokeObjectUrl =
    opts.revokeObjectUrl ?? ((url) => URL.revokeObjectURL(url));

  const cache = new Map();
  let speaking = false;
  let activeAudio = null;
  let activeAbort = null;
  let speechGuardTimer = null;
  let viVoice = null;

  function pickViVoice() {
    if (!speechSynth?.getVoices) return;
    viVoice = speechSynth.getVoices().find((v) => /^vi/i.test(v.lang)) || null;
  }
  if (speechSynth) {
    pickViVoice();
    if ("onvoiceschanged" in speechSynth) {
      speechSynth.onvoiceschanged = pickViVoice;
    }
  }

  function clearSpeechGuard() {
    if (speechGuardTimer != null) {
      clearTimeout(speechGuardTimer);
      speechGuardTimer = null;
    }
  }

  function setCache(key, blobUrl) {
    if (cache.has(key)) {
      cache.delete(key);
    } else if (cache.size >= MAX_CACHE_SIZE) {
      const oldestKey = cache.keys().next().value;
      const oldestUrl = cache.get(oldestKey);
      cache.delete(oldestKey);
      try {
        revokeObjectUrl(oldestUrl);
      } catch {}
    }
    cache.set(key, blobUrl);
  }

  function stop() {
    clearSpeechGuard();
    if (activeAbort) {
      try {
        activeAbort.abort();
      } catch {}
      activeAbort = null;
    }
    if (activeAudio) {
      try {
        activeAudio.onended = null;
        activeAudio.onerror = null;
        activeAudio.pause?.();
        activeAudio.src = "";
      } catch {}
      activeAudio = null;
    }
    try {
      speechSynth?.cancel?.();
    } catch {}
    speaking = false;
  }

  function speakViaBrowser(text) {
    if (!speechSynth || !UtteranceCtor) {
      speaking = false;
      return false;
    }
    if (!viVoice) pickViVoice();
    if (!viVoice) {
      // Avoid speaking Vietnamese text with an English voice when no vi-VN voice exists locally.
      speaking = false;
      return false;
    }
    try {
      speechSynth.cancel?.();
      const u = new UtteranceCtor(text);
      u.lang = "vi-VN";
      u.voice = viVoice;
      u.rate = 1.05;
      speaking = true;
      const done = () => {
        clearSpeechGuard();
        speaking = false;
      };
      u.onend = done;
      u.onerror = done;
      speechGuardTimer = setTimeout(done, Math.max(2000, text.length * 110));
      speechSynth.speak(u);
      return true;
    } catch {
      speaking = false;
      return false;
    }
  }

  function playUrl(url) {
    if (!AudioCtor) {
      speaking = false;
      return Promise.resolve(false);
    }
    return new Promise((resolve) => {
      const audio = new AudioCtor(url);
      activeAudio = audio;
      speaking = true;

      const finish = (ok) => {
        if (activeAudio === audio) activeAudio = null;
        speaking = false;
        resolve(ok);
      };

      audio.onended = () => finish(true);
      audio.onerror = () => finish(false);

      Promise.resolve(audio.play?.()).catch(() => finish(false));
    });
  }

  /**
   * @param {string} text
   * @returns {Promise<boolean>}
   */
  async function speak(text) {
    const clean = String(text || "").trim();
    if (!clean) return false;
    stop();

    const cacheKey = `${voice}:${clean}`;
    if (cache.has(cacheKey)) {
      const url = cache.get(cacheKey);
      // Touch for LRU order
      cache.delete(cacheKey);
      cache.set(cacheKey, url);
      const ok = await playUrl(url);
      if (ok) return true;
      cache.delete(cacheKey);
      try {
        revokeObjectUrl(url);
      } catch {}
    }

    if (fetchFn && AudioCtor) {
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      activeAbort = controller;
      try {
        const url = `${endpoint}?text=${encodeURIComponent(clean)}&voice=${encodeURIComponent(voice)}`;
        const resp = await fetchFn(url, controller ? { signal: controller.signal } : undefined);
        if (activeAbort === controller) activeAbort = null;
        const ctype = resp.headers?.get?.("content-type") || "";
        if (resp.ok && ctype.includes("audio")) {
          const blob = await resp.blob();
          const blobUrl = createObjectUrl(blob);
          setCache(cacheKey, blobUrl);
          const played = await playUrl(blobUrl);
          if (played) return true;
        }
      } catch (err) {
        if (err?.name === "AbortError") return false;
      } finally {
        if (activeAbort === controller) activeAbort = null;
      }
    }

    return speakViaBrowser(clean);
  }

  return {
    speak,
    stop,
    get isSpeaking() {
      return speaking;
    },
    get cacheSize() {
      return cache.size;
    },
  };
}
