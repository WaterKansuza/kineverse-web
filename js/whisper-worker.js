/**
 * ES Module Web Worker for Vietnamese Whisper ASR via @huggingface/transformers.
 * Uses onnx-community/whisper-tiny (q8 with automatic fp32 fallback) and numThreads = 1
 * so it works on Vercel without COOP/COEP headers.
 */

let pipelinePromise = null;

async function ensurePipeline() {
  if (pipelinePromise) return pipelinePromise;
  pipelinePromise = (async () => {
    const { pipeline, env } = await import("https://cdn.jsdelivr.net/npm/@huggingface/transformers@3");
    env.allowLocalModels = false;
    if (env.backends?.onnx?.wasm) {
      env.backends.onnx.wasm.numThreads = 1;
    }

    const fileProgress = new Map();
    const onProgress = (info) => {
      if (!info) return;
      if (info.status === "progress" && info.file && typeof info.progress === "number") {
        fileProgress.set(info.file, info.progress);
        const vals = [...fileProgress.values()];
        const avg = vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length);
        self.postMessage({ type: "progress", percent: Math.round(avg), file: info.file });
      }
    };

    let transcriber;
    try {
      transcriber = await pipeline("automatic-speech-recognition", "onnx-community/whisper-tiny", {
        dtype: "q8",
        progress_callback: onProgress,
      });
    } catch {
      fileProgress.clear();
      transcriber = await pipeline("automatic-speech-recognition", "onnx-community/whisper-tiny", {
        dtype: "fp32",
        progress_callback: onProgress,
      });
    }

    self.postMessage({ type: "ready" });
    return transcriber;
  })().catch((err) => {
    pipelinePromise = null;
    throw err;
  });
  return pipelinePromise;
}

self.onmessage = async (event) => {
  const msg = event.data || {};
  if (msg.type === "init") {
    try {
      await ensurePipeline();
    } catch (err) {
      self.postMessage({ type: "init_error", message: err?.message || String(err) });
    }
    return;
  }

  if (msg.type === "transcribe") {
    try {
      const transcriber = await ensurePipeline();
      const result = await transcriber(msg.audio, {
        language: "vietnamese",
        task: "transcribe",
      });
      const text = String(result?.text || "").trim();
      self.postMessage({ type: "result", id: msg.id, text });
    } catch (err) {
      self.postMessage({ type: "error", id: msg.id, message: err?.message || String(err) });
    }
  }
};
