/**
 * In-browser Whisper Speech-to-Text adapter:
 * - Pure 16kHz linear resampler, utterance normalizer, hallucination filter & adaptive VoiceActivitySegmenter (Node-testable)
 * - Web Audio mic capture + ES Module Whisper Web Worker bridge (bilingual EN/VI)
 */

export const TARGET_SAMPLE_RATE = 16000;

const WHISPER_HALLUCINATIONS = new Set([
  "thank you",
  "thanks for watching",
  "thank you for watching",
  "you",
  "bye",
  "subtitles by",
  "cam on",
  "cam on cac ban da xem",
  "hay dang ky kenh",
  "sub by",
]);

const FIR_TAPS = 49;
const FIR_BETA = 8.0;
const FIR_CUTOFF_HZ = 7100;
const firKernelCache = new Map();

function besselI0(x) {
  let sum = 1.0;
  let term = 1.0;
  const halfX = x * 0.5;
  for (let k = 1; k <= 20; k++) {
    term *= (halfX / k) * (halfX / k);
    sum += term;
    if (term < sum * 1e-12) break;
  }
  return sum;
}

function getAntiAliasKernel(sourceSampleRate) {
  const key = Math.round(sourceSampleRate);
  if (firKernelCache.has(key)) return firKernelCache.get(key);
  const taps = FIR_TAPS;
  const half = (taps - 1) / 2;
  const fc = Math.min(0.45, FIR_CUTOFF_HZ / sourceSampleRate);
  const denom = besselI0(FIR_BETA);
  const kernel = new Float32Array(taps);
  let sum = 0;
  for (let k = 0; k < taps; k++) {
    const n = k - half;
    const sinc = n === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * n) / (Math.PI * n);
    const ratio = n / half;
    const win = besselI0(FIR_BETA * Math.sqrt(Math.max(0, 1 - ratio * ratio))) / denom;
    const val = sinc * win;
    kernel[k] = val;
    sum += val;
  }
  for (let k = 0; k < taps; k++) kernel[k] /= sum;
  firKernelCache.set(key, kernel);
  return kernel;
}

function sampleFilteredAt(samples, centerIdx, kernel) {
  const half = (kernel.length - 1) >> 1;
  const maxIdx = samples.length - 1;
  let acc = 0;
  for (let k = 0; k < kernel.length; k++) {
    let idx = centerIdx + k - half;
    if (idx < 0) idx = 0;
    else if (idx > maxIdx) idx = maxIdx;
    acc += samples[idx] * kernel[k];
  }
  return acc;
}

/**
 * Resamples audio to 16kHz using a cached 49-tap Kaiser-windowed sinc FIR anti-aliasing
 * low-pass filter when downsampling from >16kHz.
 * @param {Float32Array} samples
 * @param {number} sourceSampleRate
 * @returns {Float32Array}
 */
export function resampleTo16k(samples, sourceSampleRate) {
  if (!samples || samples.length === 0) return new Float32Array(0);
  if (!sourceSampleRate || sourceSampleRate === TARGET_SAMPLE_RATE) {
    return new Float32Array(samples);
  }
  const ratio = sourceSampleRate / TARGET_SAMPLE_RATE;
  const outLen = Math.max(1, Math.round(samples.length / ratio));
  const out = new Float32Array(outLen);
  const kernel = sourceSampleRate > TARGET_SAMPLE_RATE ? getAntiAliasKernel(sourceSampleRate) : null;
  for (let i = 0; i < outLen; i++) {
    const srcIdx = i * ratio;
    const i0 = Math.min(samples.length - 1, Math.floor(srcIdx));
    const i1 = Math.min(samples.length - 1, i0 + 1);
    const frac = srcIdx - i0;
    if (kernel) {
      const v0 = sampleFilteredAt(samples, i0, kernel);
      if (frac === 0 || i1 === i0) {
        out[i] = v0;
      } else {
        const v1 = sampleFilteredAt(samples, i1, kernel);
        out[i] = v0 + (v1 - v0) * frac;
      }
    } else {
      out[i] = samples[i0] + (samples[i1] - samples[i0]) * frac;
    }
  }
  return out;
}

/**
 * Amplifies quiet utterances toward targetPeak while never clipping loud speech.
 * @param {Float32Array} pcm16k
 * @param {{ targetPeak?: number, maxGain?: number, minPeak?: number }} [opts]
 * @returns {Float32Array}
 */
export function normalizeUtterance(pcm16k, opts = {}) {
  if (!pcm16k || pcm16k.length === 0) return new Float32Array(0);
  const targetPeak = opts.targetPeak ?? 0.75;
  const maxGain = opts.maxGain ?? 4.0;
  const minPeak = opts.minPeak ?? 0.005;

  let peak = 0;
  for (let i = 0; i < pcm16k.length; i++) {
    const abs = Math.abs(pcm16k[i]);
    if (abs > peak) peak = abs;
  }
  if (peak < minPeak) return new Float32Array(pcm16k);

  const gain = peak < targetPeak ? Math.min(maxGain, targetPeak / peak) : Math.min(1, 0.95 / peak);
  const out = new Float32Array(pcm16k.length);
  for (let i = 0; i < pcm16k.length; i++) {
    const v = pcm16k[i] * gain;
    out[i] = v > 1 ? 1 : v < -1 ? -1 : v;
  }
  return out;
}

/**
 * @param {Float32Array} samples
 * @returns {number}
 */
export function computeRms(samples) {
  if (!samples || samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    sumSq += v * v;
  }
  return Math.sqrt(sumSq / samples.length);
}

function concatFloat32(chunks) {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Float32Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

export class VoiceActivitySegmenter {
  /** @param {Object} [opts] */
  constructor(opts = {}) {
    this.sampleRate = opts.sampleRate ?? TARGET_SAMPLE_RATE;
    this.thresholdRms = opts.thresholdRms ?? 0.015;
    this.minSpeechMs = opts.minSpeechMs ?? 250;
    this.silenceEndMs = opts.silenceEndMs ?? 550;
    this.dynamicSilence = opts.dynamicSilence ?? false;
    this.shortSilenceEndMs = opts.shortSilenceEndMs ?? 380;
    this.longSilenceEndMs = opts.longSilenceEndMs ?? 750;
    this.maxUtteranceMs = opts.maxUtteranceMs ?? 7000;
    this.preRollMs = opts.preRollMs ?? 300;
    this.adaptive = opts.adaptive ?? true;
    this.noiseMultiplier = opts.noiseMultiplier ?? 2.6;
    this.maxThresholdRms = opts.maxThresholdRms ?? 0.06;
    this.noiseFloor = 0;
    this.lastVoicedRatio = 0;
    this.reset({ resetNoise: true });
  }

  get effectiveThreshold() {
    if (!this.adaptive || this.noiseFloor <= 0) return this.thresholdRms;
    return Math.min(this.maxThresholdRms, Math.max(this.thresholdRms, this.noiseFloor * this.noiseMultiplier));
  }

  reset(opts = {}) {
    this.speaking = false;
    this.preRollChunks = [];
    this.preRollSamples = 0;
    this.speechChunks = [];
    this.speechSamples = 0;
    this.voicedSamples = 0;
    this.silenceSamples = 0;
    if (opts.resetNoise) this.noiseFloor = 0;
  }

  /**
   * @param {Float32Array} pcm16k
   * @param {{ muted?: boolean }} [opts]
   * @returns {Float32Array | null}
   */
  push(pcm16k, { muted = false } = {}) {
    if (!pcm16k || pcm16k.length === 0) return null;
    if (muted) {
      if (this.speaking || this.speechSamples > 0) this.reset();
      return null;
    }

    const msPerSample = 1000 / this.sampleRate;
    const rms = computeRms(pcm16k);
    const threshold = this.effectiveThreshold;
    const active = rms >= threshold;

    if (!this.speaking) {
      if (active) {
        this.speaking = true;
        this.speechChunks = [...this.preRollChunks, pcm16k];
        this.speechSamples = this.preRollSamples + pcm16k.length;
        this.voicedSamples = pcm16k.length;
        this.preRollChunks = [];
        this.preRollSamples = 0;
        this.silenceSamples = 0;
      } else {
        this.noiseFloor = this.noiseFloor === 0 ? rms : this.noiseFloor * 0.92 + rms * 0.08;
        this.preRollChunks.push(pcm16k);
        this.preRollSamples += pcm16k.length;
        const maxPreSamples = Math.round((this.preRollMs / 1000) * this.sampleRate);
        while (this.preRollChunks.length > 1 && this.preRollSamples - this.preRollChunks[0].length >= maxPreSamples) {
          this.preRollSamples -= this.preRollChunks.shift().length;
        }
      }
      return null;
    }

    this.speechChunks.push(pcm16k);
    this.speechSamples += pcm16k.length;
    if (active) {
      this.voicedSamples += pcm16k.length;
      this.silenceSamples = 0;
    } else {
      this.silenceSamples += pcm16k.length;
    }

    const totalMs = this.speechSamples * msPerSample;
    const silenceMs = this.silenceSamples * msPerSample;
    let effectiveSilenceEndMs = this.silenceEndMs;
    if (this.dynamicSilence) {
      const voicedMs = this.voicedSamples * msPerSample;
      if (voicedMs < 600) effectiveSilenceEndMs = Math.min(this.silenceEndMs, this.shortSilenceEndMs);
      else if (voicedMs >= 1500) effectiveSilenceEndMs = Math.max(this.silenceEndMs, this.longSilenceEndMs);
    }
    if (silenceMs >= effectiveSilenceEndMs || totalMs >= this.maxUtteranceMs) {
      return this._emitIfLongEnough();
    }
    return null;
  }

  /** @returns {Float32Array | null} */
  flush() {
    if (!this.speaking && this.speechSamples === 0) return null;
    return this._emitIfLongEnough();
  }

  _emitIfLongEnough() {
    const activeMs = this.voicedSamples * (1000 / this.sampleRate);
    this.lastVoicedRatio = this.speechSamples > 0 ? this.voicedSamples / this.speechSamples : 0;
    const audio = activeMs >= this.minSpeechMs ? concatFloat32(this.speechChunks) : null;
    this.reset();
    return audio;
  }
}

export function cleanWhisperTranscript(raw) {
  const cleaned = String(raw || "")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(/[♪♫]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";

  const normalized = cleaned
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized || WHISPER_HALLUCINATIONS.has(normalized)) return "";
  return cleaned;
}

/**
 * Estimates LZ77-style string compression ratio (>= 2.4 indicates repetitive hallucination loops).
 * @param {string} text
 * @returns {number}
 */
export function computeCompressionRatio(text) {
  const s = String(text || "").trim().toLowerCase();
  if (s.length < 12) return 1.0;
  let pos = 0;
  let tokens = 0;
  while (pos < s.length) {
    const winStart = Math.max(0, pos - 128);
    let bestLen = 0;
    if (pos > 0) {
      const maxLen = Math.min(32, s.length - pos);
      for (let len = maxLen; len >= 3; len--) {
        const sub = s.slice(pos, pos + len);
        if (s.lastIndexOf(sub, pos - 1) >= winStart) {
          bestLen = len;
          break;
        }
      }
    }
    if (bestLen >= 3) {
      pos += bestLen;
      tokens += 2;
    } else {
      pos += 1;
      tokens += 1;
    }
  }
  return s.length / Math.max(1, tokens);
}

/**
 * Metric-based Whisper hallucination rejection (compression ratio, token density, repetition, VAD ratio).
 * @param {string} text
 * @param {{ durationMs?: number, voicedRatio?: number, minVoicedRatio?: number, maxTokensPerSec?: number }} [meta]
 * @returns {boolean}
 */
export function isLikelyHallucination(text, meta = {}) {
  const cleaned = cleanWhisperTranscript(text);
  if (!cleaned) return true;
  if (computeCompressionRatio(cleaned) > 2.4) return true;

  const words = cleaned.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length >= 6) {
    // Reject obvious 1-2 word loops ("thank you thank you thank you")
    if (/(?:^| )([a-z0-9\u00c0-\u024f]+(?: [a-z0-9\u00c0-\u024f]+)?)(?: \1){2,}(?: |$)/i.test(cleaned)) {
      return true;
    }
  }
  const durationMs = Number(meta.durationMs || 0);
  if (durationMs > 0 && words.length >= 8) {
    const effectiveSec = Math.max(0.5, durationMs / 1000);
    const maxRate = meta.maxTokensPerSec ?? 10;
    if (words.length / effectiveSec > maxRate) return true;
  }
  if (typeof meta.voicedRatio === "number") {
    const minRatio = meta.minVoicedRatio ?? 0.15;
    if (meta.voicedRatio < minRatio) return true;
  }
  return false;
}

/**
 * @param {Object} [opts]
 */
export function createWhisperStt(opts = {}) {
  const createWorker =
    opts.createWorker ??
    (() => new Worker(new URL("./whisper-worker.js", import.meta.url), { type: "module" }));
  const getUserMedia =
    opts.getUserMedia ??
    ((constraints) => navigator.mediaDevices.getUserMedia(constraints));
  const AudioContextCtor =
    opts.AudioContextCtor ??
    (typeof window !== "undefined" ? window.AudioContext || window.webkitAudioContext : null);

  let worker = null;
  let currentLang = "en";
  const readyLangs = new Set();
  const readyMeta = new Map();
  let nextId = 1;
  const pending = new Map();
  let callbacks = {};

  let running = false;
  let stream = null;
  let audioCtx = null;
  let sourceNode = null;
  let procNode = null;
  let sinkNode = null;
  let lastLevelAt = 0;
  let queue = Promise.resolve();
  const segmenter = new VoiceActivitySegmenter({
    dynamicSilence: true,
    ...(opts.vadOptions || {}),
  });

  function resetWorker() {
    if (worker) {
      try { worker.terminate?.(); } catch {}
      worker = null;
    }
    readyLangs.clear();
    readyMeta.clear();
  }

  function ensureWorker(lang = currentLang) {
    if (!worker) {
      worker = createWorker();
      worker.onmessage = (e) => {
        const msg = e.data || {};
        const msgLang = msg.lang === "vi" ? "vi" : "en";
        if (msg.type === "progress") {
          if (msgLang === currentLang) callbacks.onProgress?.(msg.percent, msg.file, msgLang);
        } else if (msg.type === "ready") {
          readyLangs.add(msgLang);
          readyMeta.set(msgLang, {
            model: msg.model || null,
            device: msg.device || "wasm",
          });
          if (msgLang === currentLang) callbacks.onReady?.(msgLang, msg.model, msg.device);
        } else if (msg.type === "init_error") {
          resetWorker();
          callbacks.onError?.(new Error(msg.message || "Whisper init failed"));
        } else if (msg.type === "result") {
          const entry = pending.get(msg.id);
          if (entry) {
            pending.delete(msg.id);
            entry.resolve(cleanWhisperTranscript(msg.text));
          }
        } else if (msg.type === "error") {
          const entry = pending.get(msg.id);
          if (entry) {
            pending.delete(msg.id);
            entry.reject(new Error(msg.message || "Whisper transcribe failed"));
          }
        }
      };
      worker.onerror = (err) => {
        resetWorker();
        callbacks.onError?.(new Error(err?.message || "Whisper worker error"));
      };
    }
    if (!readyLangs.has(lang)) {
      worker.postMessage({ type: "init", lang });
    }
    return worker;
  }

  function transcribeAudio(pcm16k, lang = currentLang) {
    const w = ensureWorker(lang);
    const id = nextId++;
    const normalized = normalizeUtterance(pcm16k, { maxGain: 2.0 });
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      w.postMessage({ type: "transcribe", id, lang, audio: normalized }, [normalized.buffer]);
    });
  }

  function teardownAudio() {
    running = false;
    segmenter.reset({ resetNoise: true });
    if (procNode?.port) {
      try { procNode.port.onmessage = null; } catch {}
    }
    try { procNode?.disconnect(); } catch {}
    try { sourceNode?.disconnect(); } catch {}
    try { sinkNode?.disconnect(); } catch {}
    procNode = null;
    sourceNode = null;
    sinkNode = null;
    if (stream) {
      for (const track of stream.getTracks()) track.stop();
      stream = null;
    }
    if (audioCtx) {
      audioCtx.close?.().catch?.(() => {});
      audioCtx = null;
    }
    callbacks.onAudioLevel?.(0);
    callbacks.onMicActive?.(false);
  }

  function runTranscriptionTask(utterance, langAtEmit, { finishAfter = false, voicedRatio = undefined } = {}) {
    const durationMs = Math.round((utterance.length / TARGET_SAMPLE_RATE) * 1000);
    queue = queue.then(async () => {
      callbacks.onTranscribing?.(true);
      try {
        const text = await transcribeAudio(utterance, langAtEmit);
        if (text && !isLikelyHallucination(text, { durationMs, voicedRatio })) {
          callbacks.onTranscript?.(text);
        }
      } catch (err) {
        callbacks.onError?.(err);
      } finally {
        callbacks.onTranscribing?.(false);
      }
      if (finishAfter || (!callbacks.continuous && running)) {
        teardownAudio();
        callbacks.onEnd?.();
      }
    });
  }

  async function start(nextCallbacks = {}) {
    stop();
    callbacks = nextCallbacks;
    currentLang = nextCallbacks.lang === "vi" ? "vi" : "en";
    ensureWorker(currentLang);

    if (!AudioContextCtor || typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      callbacks.onError?.(new Error("Trình duyệt không hỗ trợ ghi âm Web Audio."));
      return;
    }

    running = true;
    let speakingUi = false;
    lastLevelAt = 0;
    queue = Promise.resolve();

    try {
      stream = await getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: false,
        },
      });
      if (!running) {
        teardownAudio();
        return;
      }

      try {
        audioCtx = new AudioContextCtor({ sampleRate: TARGET_SAMPLE_RATE });
      } catch {
        audioCtx = new AudioContextCtor();
      }
      if (audioCtx.state === "suspended" && typeof audioCtx.resume === "function") {
        await audioCtx.resume();
      }

      sourceNode = audioCtx.createMediaStreamSource(stream);
      sinkNode = audioCtx.createGain();
      sinkNode.gain.value = 0;

      const handlePcmFrame = (inputSamples) => {
        if (!running || !inputSamples || inputSamples.length === 0) return;
        const pcm16k = resampleTo16k(inputSamples, audioCtx.sampleRate);
        const muted = Boolean(callbacks.isMuted?.());
        const now = Date.now();
        if (now - lastLevelAt >= 65) {
          lastLevelAt = now;
          const level = muted ? 0 : Math.min(1, computeRms(pcm16k) / 0.12);
          callbacks.onAudioLevel?.(level);
        }
        const utterance = segmenter.push(pcm16k, { muted });

        if (segmenter.speaking !== speakingUi) {
          speakingUi = segmenter.speaking;
          callbacks.onMicActive?.(speakingUi);
        }

        if (utterance) {
          const langAtEmit = currentLang;
          runTranscriptionTask(utterance, langAtEmit, { voicedRatio: segmenter.lastVoicedRatio });
        }
      };

      const WorkletCtor = typeof AudioWorkletNode === "function" ? AudioWorkletNode : null;
      if (WorkletCtor && audioCtx.audioWorklet && typeof audioCtx.audioWorklet.addModule === "function") {
        try {
          await audioCtx.audioWorklet.addModule(new URL("./pcm-worklet.js", import.meta.url).href);
          if (!running) {
            teardownAudio();
            return;
          }
          const chunkSamples = Math.max(512, Math.round(audioCtx.sampleRate * 0.032));
          procNode = new WorkletCtor(audioCtx, "pcm-capture-processor", {
            processorOptions: { chunkSamples },
          });
          procNode.port.onmessage = (e) => {
            if (e.data instanceof Float32Array) handlePcmFrame(e.data);
          };
        } catch {
          procNode = null;
        }
      }

      if (!procNode) {
        procNode = audioCtx.createScriptProcessor(4096, 1, 1);
        procNode.onaudioprocess = (e) => {
          handlePcmFrame(e.inputBuffer.getChannelData(0));
        };
      }

      sourceNode.connect(procNode);
      procNode.connect(sinkNode);
      sinkNode.connect(audioCtx.destination);
    } catch (err) {
      teardownAudio();
      const friendly =
        err?.name === "NotAllowedError"
          ? new Error("Chưa cho phép micro. Bấm biểu tượng ổ khóa trên thanh địa chỉ để cấp quyền.")
          : err?.name === "NotFoundError"
            ? new Error("Không tìm thấy micro trên thiết bị.")
            : err;
      callbacks.onError?.(friendly);
    }
  }

  function prewarm(lang = currentLang) {
    const targetLang = lang === "vi" ? "vi" : "en";
    ensureWorker(targetLang);
  }

  function hasBufferedSpeech() {
    return Boolean(running && (segmenter.speaking || segmenter.voicedSamples > 0));
  }

  function commitAndStop() {
    if (!running) {
      stop();
      return false;
    }
    const flushed = segmenter.flush();
    const langAtEmit = currentLang;
    teardownAudio();
    if (!flushed) {
      callbacks.onEnd?.();
      return false;
    }
    runTranscriptionTask(flushed, langAtEmit, {
      finishAfter: true,
      voicedRatio: segmenter.lastVoicedRatio,
    });
    return true;
  }

  function stop() {
    teardownAudio();
    for (const [id, entry] of pending.entries()) {
      pending.delete(id);
      entry.resolve("");
    }
  }

  return {
    start,
    stop,
    commitAndStop,
    hasBufferedSpeech,
    prewarm,
    isReadyFor(lang) {
      return readyLangs.has(lang === "vi" ? "vi" : "en");
    },
    getDeviceFor(lang) {
      return readyMeta.get(lang === "vi" ? "vi" : "en")?.device ?? null;
    },
    getModelFor(lang) {
      return readyMeta.get(lang === "vi" ? "vi" : "en")?.model ?? null;
    },
    get isReady() {
      return readyLangs.has(currentLang);
    },
    get isRunning() {
      return running;
    },
  };
}
