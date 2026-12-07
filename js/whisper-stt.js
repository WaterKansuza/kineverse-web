/**
 * In-browser Whisper Speech-to-Text adapter:
 * - Pure 16kHz linear resampler & VoiceActivitySegmenter (Node-testable)
 * - Web Audio mic capture + ES Module Whisper Web Worker bridge
 */

export const TARGET_SAMPLE_RATE = 16000;

/**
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
  for (let i = 0; i < outLen; i++) {
    const srcIdx = i * ratio;
    const i0 = Math.floor(srcIdx);
    const i1 = Math.min(samples.length - 1, i0 + 1);
    const frac = srcIdx - i0;
    out[i] = samples[i0] + (samples[i1] - samples[i0]) * frac;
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
    this.silenceEndMs = opts.silenceEndMs ?? 850;
    this.maxUtteranceMs = opts.maxUtteranceMs ?? 7000;
    this.preRollMs = opts.preRollMs ?? 250;
    this.reset();
  }

  reset() {
    this.speaking = false;
    this.preRollChunks = [];
    this.preRollSamples = 0;
    this.speechChunks = [];
    this.speechSamples = 0;
    this.voicedSamples = 0;
    this.silenceSamples = 0;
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
    const active = rms >= this.thresholdRms;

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
    if (silenceMs >= this.silenceEndMs || totalMs >= this.maxUtteranceMs) {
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
    const audio = activeMs >= this.minSpeechMs ? concatFloat32(this.speechChunks) : null;
    this.reset();
    return audio;
  }
}

function cleanWhisperTranscript(raw) {
  const cleaned = String(raw || "")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned;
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
  let workerReady = false;
  let nextId = 1;
  const pending = new Map();
  let callbacks = {};

  let running = false;
  let stream = null;
  let audioCtx = null;
  let sourceNode = null;
  let procNode = null;
  let sinkNode = null;
  const segmenter = new VoiceActivitySegmenter(opts.vadOptions);

  function resetWorker() {
    if (worker) {
      try { worker.terminate?.(); } catch {}
      worker = null;
    }
    workerReady = false;
  }

  function ensureWorker() {
    if (worker) return worker;
    worker = createWorker();
    worker.onmessage = (e) => {
      const msg = e.data || {};
      if (msg.type === "progress") {
        callbacks.onProgress?.(msg.percent, msg.file);
      } else if (msg.type === "ready") {
        workerReady = true;
        callbacks.onReady?.();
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
    worker.postMessage({ type: "init" });
    return worker;
  }

  function transcribeAudio(pcm16k) {
    const w = ensureWorker();
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      w.postMessage({ type: "transcribe", id, audio: pcm16k }, [pcm16k.buffer]);
    });
  }

  function teardownAudio() {
    running = false;
    segmenter.reset();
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
    callbacks.onMicActive?.(false);
  }

  async function start(nextCallbacks = {}) {
    stop();
    callbacks = nextCallbacks;
    ensureWorker();

    if (!AudioContextCtor || typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      callbacks.onError?.(new Error("Trình duyệt không hỗ trợ ghi âm Web Audio."));
      return;
    }

    running = true;
    let speakingUi = false;
    let queue = Promise.resolve();

    try {
      stream = await getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      if (!running) {
        teardownAudio();
        return;
      }

      audioCtx = new AudioContextCtor();
      if (audioCtx.state === "suspended" && typeof audioCtx.resume === "function") {
        await audioCtx.resume();
      }

      sourceNode = audioCtx.createMediaStreamSource(stream);
      procNode = audioCtx.createScriptProcessor(4096, 1, 1);
      sinkNode = audioCtx.createGain();
      sinkNode.gain.value = 0;

      procNode.onaudioprocess = (e) => {
        if (!running) return;
        const input = e.inputBuffer.getChannelData(0);
        const pcm16k = resampleTo16k(input, audioCtx.sampleRate);
        const muted = Boolean(callbacks.isMuted?.());
        const utterance = segmenter.push(pcm16k, { muted });

        if (segmenter.speaking !== speakingUi) {
          speakingUi = segmenter.speaking;
          callbacks.onMicActive?.(speakingUi);
        }

        if (utterance) {
          queue = queue.then(async () => {
            try {
              const text = await transcribeAudio(utterance);
              if (text) callbacks.onTranscript?.(text);
            } catch (err) {
              callbacks.onError?.(err);
            }
            if (!callbacks.continuous && running) {
              teardownAudio();
              callbacks.onEnd?.();
            }
          });
        }
      };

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
    get isReady() {
      return workerReady;
    },
    get isRunning() {
      return running;
    },
  };
}
