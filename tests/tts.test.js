import test from "node:test";
import assert from "node:assert/strict";
import { splitTtsChunks, synthesizeTts, synthesizeVietnameseTts } from "../api/tts.js";
import { createVietnameseTts } from "../js/vietnamese-tts.js";

test("splitTtsChunks preserves Vietnamese sentences cleanly under maxLen", () => {
  const short = splitTtsChunks("Phóng to đầu rồng 25%.", 180);
  assert.deepEqual(short, ["Phóng to đầu rồng 25%."]);

  const long = "Phóng to đầu rồng 25%, sau đó xoay đầu rồng 360 độ theo chiều kim đồng hồ, tiếp theo di chuyển thân rồng sang trái rồi đưa về kích thước ban đầu.";
  const parts = splitTtsChunks(long, 60);
  assert.ok(parts.length >= 3);
  for (const p of parts) assert.ok(p.length <= 60);
});

test("synthesizeVietnameseTts uses Edge Neural first and falls back to Google TTS on error", async () => {
  const rEdge = await synthesizeVietnameseTts("Xin chào", {
    synthesizeEdge: async () => Buffer.from("edge-mp3"),
    fetchGoogle: async () => {
      throw new Error("should not call google");
    },
  });
  assert.equal(rEdge.provider, "edge-neural");
  assert.equal(rEdge.voice, "vi-VN-HoaiMyNeural");
  assert.equal(rEdge.audio.toString(), "edge-mp3");

  const rFallback = await synthesizeVietnameseTts("Xin chào", {
    synthesizeEdge: async () => {
      throw new Error("edge blocked");
    },
    fetchGoogle: async () => Buffer.from("google-mp3"),
  });
  assert.equal(rFallback.provider, "google-tts");
  assert.equal(rFallback.audio.toString(), "google-mp3");

  await assert.rejects(() => synthesizeVietnameseTts("   "), /Missing text/);
});

test("createVietnameseTts caches blob URLs on repeated phrases and tracks isSpeaking", async () => {
  let fetchCount = 0;
  let urlSeq = 0;
  const createdUrls = [];
  const audioEvents = [];

  class FakeAudio {
    constructor(src) {
      this.src = src;
      this.onended = null;
      this.onerror = null;
      audioEvents.push(this);
    }
    play() {
      return Promise.resolve();
    }
    pause() {}
  }

  const tts = createVietnameseTts({
    fetchFn: async () => {
      fetchCount += 1;
      return {
        ok: true,
        headers: { get: () => "audio/mpeg" },
        blob: async () => ({ size: 128 }),
      };
    },
    AudioCtor: FakeAudio,
    speechSynthesisObj: null,
    createObjectUrl: () => {
      const u = `blob:tts-${++urlSeq}`;
      createdUrls.push(u);
      return u;
    },
    revokeObjectUrl: () => {},
  });

  const p1 = tts.speak("Phóng to đầu rồng");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(tts.isSpeaking, true);
  assert.equal(fetchCount, 1);
  audioEvents[0].onended();
  assert.equal(await p1, true);
  assert.equal(tts.isSpeaking, false);

  // Repeated phrase uses LRU cache with zero extra fetch
  const p2 = tts.speak("Phóng to đầu rồng");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fetchCount, 1);
  assert.equal(tts.isSpeaking, true);
  audioEvents[1].onended();
  assert.equal(await p2, true);
  assert.equal(tts.cacheSize, 1);
});

test("createVietnameseTts falls back safely when /api/tts returns 500", async () => {
  let spokenText = null;
  class FakeUtterance {
    constructor(t) {
      this.text = t;
      this.onend = null;
    }
  }
  const tts = createVietnameseTts({
    fetchFn: async () => ({ ok: false, status: 500, headers: { get: () => "application/json" } }),
    AudioCtor: class {},
    UtteranceCtor: FakeUtterance,
    speechSynthesisObj: {
      getVoices: () => [{ lang: "vi-VN", name: "Vietnamese" }],
      cancel() {},
      speak(u) {
        spokenText = u.text;
        u.onend?.();
      },
    },
  });

  const ok = await tts.speak("Xin chào");
  assert.equal(ok, true);
  assert.equal(spokenText, "Xin chào");
  assert.equal(tts.isSpeaking, false);
});

test("synthesizeTts and createVietnameseTts support English voices and lang routing", async () => {
  let googleLangSeen = null;
  const rEn = await synthesizeTts("Scale up dragon head 25 percent.", {
    lang: "en",
    synthesizeEdge: async () => {
      throw new Error("edge unavailable");
    },
    fetchGoogle: async (_text, lang) => {
      googleLangSeen = lang;
      return Buffer.from("en-google-mp3");
    },
  });
  assert.equal(rEn.voice, "en-US-JennyNeural");
  assert.equal(rEn.lang, "en");
  assert.equal(googleLangSeen, "en");

  const requestedUrls = [];
  class FakeAudio {
    constructor(src) {
      this.src = src;
      this.onended = null;
      this.onerror = null;
    }
    play() {
      setTimeout(() => this.onended?.(), 1);
      return Promise.resolve();
    }
    pause() {}
  }

  let seq = 0;
  const player = createVietnameseTts({
    fetchFn: async (url) => {
      requestedUrls.push(url);
      return {
        ok: true,
        headers: { get: () => "audio/mpeg" },
        blob: async () => ({ size: 64 }),
      };
    },
    AudioCtor: FakeAudio,
    speechSynthesisObj: null,
    createObjectUrl: () => `blob:bilingual-${++seq}`,
    revokeObjectUrl: () => {},
  });

  await player.speak("Scale up dragon head", { lang: "en" });
  await player.speak("Phóng to đầu rồng", { lang: "vi" });
  assert.match(requestedUrls[0], /lang=en&voice=en-US-JennyNeural/);
  assert.match(requestedUrls[1], /lang=vi&voice=vi-VN-HoaiMyNeural/);
  assert.equal(player.cacheSize, 2);
});

test("createVietnameseTts playback safety guard clears isSpeaking if audio never emits onended", async () => {
  class HangingAudio {
    constructor(src) {
      this.src = src;
      this.onended = null;
      this.onerror = null;
    }
    play() {
      return Promise.resolve();
    }
    pause() {}
  }

  const tts = createVietnameseTts({
    playbackGuardMs: 25,
    fetchFn: async () => ({
      ok: true,
      headers: { get: () => "audio/mpeg" },
      blob: async () => ({ size: 32 }),
    }),
    AudioCtor: HangingAudio,
    speechSynthesisObj: null,
    createObjectUrl: () => "blob:hanging",
    revokeObjectUrl: () => {},
  });

  const ok = await tts.speak("Test guard");
  assert.equal(ok, false);
  assert.equal(tts.isSpeaking, false);
});
