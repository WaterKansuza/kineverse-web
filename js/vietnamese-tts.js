/**
 * Client-side Bilingual Text-to-Speech player (Vietnamese + English):
 * - Primary: GET ./api/tts (vi-VN-HoaiMyNeural / en-US-JennyNeural via edge-tts-universal / Google TTS fallback)
 *   with LRU Blob URL cache keyed per language & voice.
 * - Fallback: browser speechSynthesis matching only the requested language family (never mixes EN/VI accents).
 * - Exposes `isSpeaking` so VoiceSession's mic echo guard mutes self-playback.
 */

const MAX_CACHE_SIZE = 40;
const DEFAULT_VOICE_BY_LANG = {
  vi: "vi-VN-HoaiMyNeural",
  en: "en-US-JennyNeural",
};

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
  const defaultVoice = opts.voice ?? "vi-VN-HoaiMyNeural";
  const defaultLang = defaultVoice.startsWith("en-") ? "en" : "vi";
  const playbackGuardMs = opts.playbackGuardMs ?? null;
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
  let lastEndedAt = 0;
  let lastSpokenText = "";
  const voicesByLang = { vi: null, en: null };

  function pickVoices() {
    if (!speechSynth?.getVoices) return;
    const all = speechSynth.getVoices();
    voicesByLang.vi = all.find((v) => /^vi/i.test(v.lang)) || null;
    voicesByLang.en = all.find((v) => /^en/i.test(v.lang)) || null;
  }
  if (speechSynth) {
    pickVoices();
    if ("onvoiceschanged" in speechSynth) {
      speechSynth.onvoiceschanged = pickVoices;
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
    if (speaking) lastEndedAt = Date.now();
    speaking = false;
  }

  function speakViaBrowser(text, lang) {
    if (!speechSynth || !UtteranceCtor) {
      speaking = false;
      return false;
    }
    if (!voicesByLang[lang]) pickVoices();
    const matchedVoice = voicesByLang[lang];
    if (!matchedVoice) {
      // Never read one language with the other language's voice accent.
      speaking = false;
      return false;
    }
    try {
      speechSynth.cancel?.();
      const u = new UtteranceCtor(text);
      u.lang = lang === "en" ? "en-US" : "vi-VN";
      u.voice = matchedVoice;
      u.rate = 1.05;
      speaking = true;
      const done = () => {
        clearSpeechGuard();
        if (speaking) lastEndedAt = Date.now();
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

  function playUrl(url, textLen = 40) {
    if (!AudioCtor) {
      speaking = false;
      return Promise.resolve(false);
    }
    return new Promise((resolve) => {
      clearSpeechGuard();
      const audio = new AudioCtor(url);
      activeAudio = audio;
      speaking = true;
      let settled = false;

      const finish = (ok) => {
        if (settled) return;
        settled = true;
        clearSpeechGuard();
        if (activeAudio === audio) activeAudio = null;
        if (speaking) lastEndedAt = Date.now();
        speaking = false;
        resolve(ok);
      };

      const guardTimeoutMs =
        typeof playbackGuardMs === "number" && playbackGuardMs > 0
          ? playbackGuardMs
          : Math.max(5000, textLen * 150);
      speechGuardTimer = setTimeout(() => finish(false), guardTimeoutMs);

      audio.onended = () => finish(true);
      audio.onerror = () => finish(false);

      Promise.resolve(audio.play?.()).catch(() => finish(false));
    });
  }

  /**
   * @param {string} text
   * @param {{ lang?: "vi" | "en", voice?: string }} [speakOpts]
   * @returns {Promise<boolean>}
   */
  async function speak(text, speakOpts = {}) {
    const clean = String(text || "").trim();
    if (!clean) return false;
    stop();
    lastSpokenText = clean;

    const effectiveLang =
      speakOpts.lang === "en" ? "en" : speakOpts.lang === "vi" ? "vi" : defaultLang;
    const effectiveVoice =
      speakOpts.voice ||
      (defaultVoice.startsWith(`${effectiveLang}-`)
        ? defaultVoice
        : DEFAULT_VOICE_BY_LANG[effectiveLang]);

    const cacheKey = `${effectiveLang}:${effectiveVoice}:${clean}`;
    if (cache.has(cacheKey)) {
      const url = cache.get(cacheKey);
      cache.delete(cacheKey);
      cache.set(cacheKey, url);
      const ok = await playUrl(url, clean.length);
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
        const url =
          `${endpoint}?text=${encodeURIComponent(clean)}&lang=${encodeURIComponent(effectiveLang)}&voice=${encodeURIComponent(effectiveVoice)}`;
        const resp = await fetchFn(url, controller ? { signal: controller.signal } : undefined);
        if (activeAbort === controller) activeAbort = null;
        const ctype = resp.headers?.get?.("content-type") || "";
        if (resp.ok && ctype.includes("audio")) {
          const blob = await resp.blob();
          const blobUrl = createObjectUrl(blob);
          setCache(cacheKey, blobUrl);
          const played = await playUrl(blobUrl, clean.length);
          if (played) return true;
        }
      } catch (err) {
        if (err?.name === "AbortError") return false;
      } finally {
        if (activeAbort === controller) activeAbort = null;
      }
    }

    return speakViaBrowser(clean, effectiveLang);
  }

  return {
    speak,
    stop,
    get isSpeaking() {
      return speaking;
    },
    get lastEndedAt() {
      return lastEndedAt;
    },
    get lastSpokenText() {
      return lastSpokenText;
    },
    get cacheSize() {
      return cache.size;
    },
  };
}
