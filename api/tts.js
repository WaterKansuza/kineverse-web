/**
 * Vercel Serverless Function: GET/POST /api/tts
 * Synthesizes natural Vietnamese & English speech (`vi-VN-HoaiMyNeural` / `en-US-JennyNeural` via edge-tts-universal),
 * automatically falling back to Google Translate TTS (`tl=vi` / `tl=en`) if Edge TTS fails.
 */

const ALLOWED_VOICES = new Set([
  "vi-VN-HoaiMyNeural",
  "vi-VN-NamMinhNeural",
  "en-US-JennyNeural",
  "en-US-GuyNeural",
]);
const DEFAULT_VI_VOICE = "vi-VN-HoaiMyNeural";
const DEFAULT_EN_VOICE = "en-US-JennyNeural";
const MAX_TEXT_LENGTH = 400;

function defaultVoiceForLang(lang) {
  return lang === "en" ? DEFAULT_EN_VOICE : DEFAULT_VI_VOICE;
}

/**
 * @param {string} text
 * @param {number} [maxLen]
 * @returns {string[]}
 */
export function splitTtsChunks(text, maxLen = 180) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];

  const chunks = [];
  let rest = clean;
  while (rest.length > maxLen) {
    let cut = -1;
    for (const sep of [". ", ", ", "; ", ": ", " "]) {
      const idx = rest.lastIndexOf(sep, maxLen);
      if (idx > Math.floor(maxLen * 0.35)) {
        cut = idx + sep.length;
        break;
      }
    }
    if (cut <= 0) cut = maxLen;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks.filter(Boolean);
}

let edgeBlockedUntil = 0;

async function defaultSynthesizeEdge(text, voice) {
  if (Date.now() < edgeBlockedUntil) {
    throw new Error("Edge TTS circuit open");
  }
  const { Communicate } = await import("edge-tts-universal");
  const run = (async () => {
    const communicate = new Communicate(text, {
      voice,
      connectionTimeout: 2500,
    });
    const parts = [];
    for await (const chunk of communicate.stream()) {
      if (chunk.type === "audio" && chunk.data) {
        parts.push(Buffer.isBuffer(chunk.data) ? chunk.data : Buffer.from(chunk.data));
      }
    }
    const buf = Buffer.concat(parts);
    if (buf.length === 0) throw new Error("Edge TTS returned empty audio");
    return buf;
  })();

  let timer;
  try {
    return await Promise.race([
      run,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Edge TTS timeout")), 2500);
      }),
    ]);
  } catch (err) {
    edgeBlockedUntil = Date.now() + 5 * 60 * 1000;
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function defaultFetchGoogle(text, lang = "vi") {
  const chunks = splitTtsChunks(text, 180);
  const tl = lang === "en" ? "en" : "vi";
  const buffers = [];
  for (const part of chunks) {
    const url =
      `https://translate.google.com/translate_tts?ie=UTF-8&tl=${tl}&client=tw-ob&q=${encodeURIComponent(part)}`;
    const resp = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        Referer: "https://translate.google.com/",
      },
      signal: AbortSignal.timeout ? AbortSignal.timeout(5000) : undefined,
    });
    if (!resp.ok) throw new Error(`Google TTS HTTP ${resp.status}`);
    const ab = await resp.arrayBuffer();
    if (ab.byteLength === 0) throw new Error("Google TTS returned empty audio");
    buffers.push(Buffer.from(ab));
  }
  return Buffer.concat(buffers);
}

/**
 * @param {string} rawText
 * @param {{
 *   lang?: "vi" | "en",
 *   voice?: string,
 *   synthesizeEdge?: (text: string, voice: string) => Promise<Buffer>,
 *   fetchGoogle?: (text: string, lang: "vi" | "en") => Promise<Buffer>,
 * }} [opts]
 * @returns {Promise<{ audio: Buffer, provider: "edge-neural" | "google-tts", voice: string, lang: "vi" | "en" }>}
 */
export async function synthesizeTts(rawText, opts = {}) {
  const text = String(rawText || "").replace(/\s+/g, " ").trim().slice(0, MAX_TEXT_LENGTH);
  if (!text) throw new Error("Missing text parameter");

  const lang = opts.lang === "en" || (!opts.lang && opts.voice?.startsWith?.("en-")) ? "en" : "vi";
  const voice = ALLOWED_VOICES.has(opts.voice) ? opts.voice : defaultVoiceForLang(lang);
  const synthesizeEdge = opts.synthesizeEdge ?? defaultSynthesizeEdge;
  const fetchGoogle = opts.fetchGoogle ?? defaultFetchGoogle;

  try {
    const audio = await synthesizeEdge(text, voice);
    if (audio && audio.length > 0) {
      return { audio, provider: "edge-neural", voice, lang };
    }
  } catch {}

  const audio = await fetchGoogle(text, lang);
  return { audio, provider: "google-tts", voice, lang };
}

/**
 * Backward-compatible alias for Vietnamese TTS callers.
 */
export function synthesizeVietnameseTts(rawText, opts = {}) {
  return synthesizeTts(rawText, {
    ...opts,
    lang: opts.lang ?? (opts.voice?.startsWith?.("en-") ? "en" : "vi"),
  });
}

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") {
    return res.status(405).json({ error: "Method Not Allowed" });
  }

  let text = "";
  let voice;
  let lang;
  if (req.method === "GET") {
    text = String(req.query?.text || "");
    voice = req.query?.voice ? String(req.query.voice) : undefined;
    lang = req.query?.lang ? String(req.query.lang) : undefined;
  } else {
    let body = req.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {
        body = {};
      }
    }
    text = String(body?.text || "");
    voice = body?.voice ? String(body.voice) : undefined;
    lang = body?.lang ? String(body.lang) : undefined;
  }

  if (!text.trim()) {
    return res.status(400).json({ error: "Missing text" });
  }

  try {
    const result = await synthesizeTts(text, { lang, voice });
    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Cache-Control", "public, max-age=86400, s-maxage=86400");
    res.setHeader("X-TTS-Provider", result.provider);
    return res.status(200).send(result.audio);
  } catch (err) {
    return res.status(502).json({ error: err?.message || "TTS failed" });
  }
}
