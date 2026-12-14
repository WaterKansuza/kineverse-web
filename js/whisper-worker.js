/**
 * ES Module Web Worker for Bilingual Whisper ASR via @huggingface/transformers.
 * - EN ("en"): onnx-community/whisper-tiny.en (q8) -> whisper-base.en (q8) -> whisper-tiny.en (fp32)
 * - VI ("vi"): huuquyet/PhoWhisper-tiny (q8), fallback onnx-community/whisper-tiny (q8 -> fp32)
 * Tries WebGPU acceleration when supported, falling back cleanly to WASM with numThreads = 1
 * so it runs cleanly on Vercel HTTPS without COOP/COEP headers.
 */

const MODEL_CANDIDATES = {
  en: [
    { model: "onnx-community/whisper-tiny.en", dtype: "q8", englishOnly: true },
    { model: "onnx-community/whisper-base.en", dtype: "q8", englishOnly: true },
    { model: "onnx-community/whisper-tiny.en", dtype: "fp32", englishOnly: true },
  ],
  vi: [
    { model: "huuquyet/PhoWhisper-tiny", dtype: "q8", englishOnly: false },
    { model: "onnx-community/whisper-tiny", dtype: "q8", englishOnly: false },
    { model: "onnx-community/whisper-tiny", dtype: "fp32", englishOnly: false },
  ],
};

let transformersPromise = null;
const pipelines = new Map();
let webgpuBroken = false;

async function hasWebGpu() {
  if (webgpuBroken) return false;
  try {
    if (typeof navigator === "undefined" || !navigator.gpu || typeof navigator.gpu.requestAdapter !== "function") {
      return false;
    }
    const adapter = await navigator.gpu.requestAdapter();
    return Boolean(adapter);
  } catch {
    return false;
  }
}

function normLang(lang) {
  return lang === "vi" ? "vi" : "en";
}

async function getTransformers() {
  if (!transformersPromise) {
    transformersPromise = (async () => {
      const mod = await import("https://cdn.jsdelivr.net/npm/@huggingface/transformers@3");
      mod.env.allowLocalModels = false;
      if (mod.env.backends?.onnx?.wasm) {
        mod.env.backends.onnx.wasm.numThreads = 1;
      }
      return mod;
    })().catch((err) => {
      transformersPromise = null;
      throw err;
    });
  }
  return transformersPromise;
}

async function ensurePipeline(rawLang, { forceWasm = false, allowWebGpu = false } = {}) {
  const lang = normLang(rawLang);
  if (!forceWasm && pipelines.has(lang)) return pipelines.get(lang);
  if (forceWasm) pipelines.delete(lang);

  const loadPromise = (async () => {
    const { pipeline } = await getTransformers();
    const candidates = MODEL_CANDIDATES[lang];
    const tryWebGpu = allowWebGpu && !forceWasm && (await hasWebGpu());
    const fileProgress = new Map();
    const onProgress = (info) => {
      if (!info) return;
      if (info.status === "progress" && info.file && typeof info.progress === "number") {
        fileProgress.set(info.file, info.progress);
        const vals = [...fileProgress.values()];
        const avg = vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length);
        self.postMessage({ type: "progress", lang, percent: Math.round(avg), file: info.file });
      }
    };

    let lastErr = null;
    for (const cand of candidates) {
      if (tryWebGpu) {
        fileProgress.clear();
        try {
          const transcriber = await pipeline("automatic-speech-recognition", cand.model, {
            device: "webgpu",
            dtype: "fp32",
            progress_callback: onProgress,
          });
          const entry = { transcriber, englishOnly: cand.englishOnly, model: cand.model, device: "webgpu" };
          self.postMessage({ type: "ready", lang, model: cand.model, device: "webgpu" });
          return entry;
        } catch (err) {
          lastErr = err;
        }
      }

      fileProgress.clear();
      try {
        const transcriber = await pipeline("automatic-speech-recognition", cand.model, {
          dtype: cand.dtype,
          progress_callback: onProgress,
        });
        const entry = { transcriber, englishOnly: cand.englishOnly, model: cand.model, device: "wasm" };
        self.postMessage({ type: "ready", lang, model: cand.model, device: "wasm" });
        return entry;
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error(`Could not load Whisper model for ${lang}`);
  })().catch((err) => {
    pipelines.delete(lang);
    throw err;
  });

  pipelines.set(lang, loadPromise);
  return loadPromise;
}

async function runInference(entry, audio) {
  const { transcriber, englishOnly } = entry;
  if (englishOnly) {
    // English-only .en Whisper models throw if language/task options are passed.
    try {
      return await transcriber(audio, { max_new_tokens: 32, return_timestamps: false });
    } catch {
      return await transcriber(audio);
    }
  }
  try {
    return await transcriber(audio, {
      language: "vietnamese",
      task: "transcribe",
      max_new_tokens: 32,
      return_timestamps: false,
    });
  } catch {
    try {
      return await transcriber(audio, {
        language: "vietnamese",
        task: "transcribe",
      });
    } catch {
      return await transcriber(audio);
    }
  }
}

self.onmessage = async (event) => {
  const msg = event.data || {};
  const lang = normLang(msg.lang);

  if (msg.type === "init") {
    try {
      await ensurePipeline(lang, { allowWebGpu: Boolean(msg.allowWebGpu) });
    } catch (err) {
      self.postMessage({ type: "init_error", lang, message: err?.message || String(err) });
    }
    return;
  }

  if (msg.type === "transcribe") {
    try {
      let entry = await ensurePipeline(lang, { allowWebGpu: Boolean(msg.allowWebGpu) });
      let result;
      try {
        result = await runInference(entry, msg.audio);
      } catch (err) {
        if (entry.device === "webgpu") {
          webgpuBroken = true;
          entry = await ensurePipeline(lang, { forceWasm: true });
          result = await runInference(entry, msg.audio);
        } else {
          throw err;
        }
      }
      const text = String(result?.text || "").trim();
      self.postMessage({ type: "result", id: msg.id, lang, text });
    } catch (err) {
      self.postMessage({ type: "error", id: msg.id, lang, message: err?.message || String(err) });
    }
  }
};
