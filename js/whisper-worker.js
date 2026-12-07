/**
 * ES Module Web Worker for Bilingual Whisper ASR via @huggingface/transformers.
 * - EN ("en"): onnx-community/whisper-base.en (q8 -> fp32), fallback onnx-community/whisper-tiny.en (q8)
 * - VI ("vi"): huuquyet/PhoWhisper-tiny (q8), fallback onnx-community/whisper-tiny (q8 -> fp32)
 * Uses numThreads = 1 so it runs cleanly on Vercel HTTPS without COOP/COEP headers.
 */

const MODEL_CANDIDATES = {
  en: [
    { model: "onnx-community/whisper-base.en", dtype: "q8", englishOnly: true },
    { model: "onnx-community/whisper-base.en", dtype: "fp32", englishOnly: true },
    { model: "onnx-community/whisper-tiny.en", dtype: "q8", englishOnly: true },
  ],
  vi: [
    { model: "huuquyet/PhoWhisper-tiny", dtype: "q8", englishOnly: false },
    { model: "onnx-community/whisper-tiny", dtype: "q8", englishOnly: false },
    { model: "onnx-community/whisper-tiny", dtype: "fp32", englishOnly: false },
  ],
};

let transformersPromise = null;
const pipelines = new Map();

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

async function ensurePipeline(rawLang) {
  const lang = normLang(rawLang);
  if (pipelines.has(lang)) return pipelines.get(lang);

  const loadPromise = (async () => {
    const { pipeline } = await getTransformers();
    const candidates = MODEL_CANDIDATES[lang];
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
      fileProgress.clear();
      try {
        const transcriber = await pipeline("automatic-speech-recognition", cand.model, {
          dtype: cand.dtype,
          progress_callback: onProgress,
        });
        const entry = { transcriber, englishOnly: cand.englishOnly, model: cand.model };
        self.postMessage({ type: "ready", lang, model: cand.model });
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

self.onmessage = async (event) => {
  const msg = event.data || {};
  const lang = normLang(msg.lang);

  if (msg.type === "init") {
    try {
      await ensurePipeline(lang);
    } catch (err) {
      self.postMessage({ type: "init_error", lang, message: err?.message || String(err) });
    }
    return;
  }

  if (msg.type === "transcribe") {
    try {
      const { transcriber, englishOnly } = await ensurePipeline(lang);
      let result;
      if (englishOnly) {
        // English-only .en Whisper models throw if language/task options are passed.
        result = await transcriber(msg.audio);
      } else {
        try {
          result = await transcriber(msg.audio, {
            language: "vietnamese",
            task: "transcribe",
          });
        } catch {
          result = await transcriber(msg.audio);
        }
      }
      const text = String(result?.text || "").trim();
      self.postMessage({ type: "result", id: msg.id, lang, text });
    } catch (err) {
      self.postMessage({ type: "error", id: msg.id, lang, message: err?.message || String(err) });
    }
  }
};
