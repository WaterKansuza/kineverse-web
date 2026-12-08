import test from "node:test";
import assert from "node:assert/strict";
import {
  resampleTo16k,
  computeRms,
  normalizeUtterance,
  cleanWhisperTranscript,
  VoiceActivitySegmenter,
} from "../js/whisper-stt.js";

function makeConstantChunk(ms, value, sampleRate = 16000) {
  const len = Math.round((ms / 1000) * sampleRate);
  const arr = new Float32Array(len);
  arr.fill(value);
  return arr;
}

test("resampleTo16k downsamples 48kHz to 16kHz preserving length ratio and amplitude", () => {
  const src = makeConstantChunk(100, 0.25, 48000);
  const out = resampleTo16k(src, 48000);
  assert.equal(out.length, 1600);
  assert.ok(Math.abs(out[0] - 0.25) < 1e-6);
  assert.ok(Math.abs(out[1599] - 0.25) < 1e-6);

  const same = resampleTo16k(out, 16000);
  assert.equal(same.length, 1600);
  assert.notEqual(same, out);
});

test("VoiceActivitySegmenter defaults silenceEndMs to 550ms for snappier Whisper cutoff", () => {
  const vad = new VoiceActivitySegmenter();
  assert.equal(vad.silenceEndMs, 550);
});

test("VoiceActivitySegmenter ignores silence, segments speech with pre-roll, and drops brief noise", () => {
  const vad = new VoiceActivitySegmenter({
    thresholdRms: 0.02,
    minSpeechMs: 250,
    silenceEndMs: 500,
    preRollMs: 100,
    maxUtteranceMs: 3000,
  });

  // 1. Silence alone emits nothing
  assert.equal(vad.push(makeConstantChunk(200, 0.001)), null);

  // 2. Brief 100ms noise spike + silence is discarded (< minSpeechMs)
  assert.equal(vad.push(makeConstantChunk(100, 0.1)), null);
  assert.equal(vad.push(makeConstantChunk(550, 0.001)), null);

  // 3. Real 400ms speech preceded by 100ms pre-roll, followed by 550ms silence -> emits utterance
  assert.equal(vad.push(makeConstantChunk(100, 0.002)), null);
  assert.equal(vad.push(makeConstantChunk(400, 0.12)), null);
  const utterance = vad.push(makeConstantChunk(550, 0.001));
  assert.ok(utterance instanceof Float32Array);
  assert.ok(computeRms(utterance) > 0.02);
  assert.ok(utterance.length >= 16000 * 0.9);
});

test("VoiceActivitySegmenter suppresses audio while muted (TTS echo guard) and flushes on demand", () => {
  const vad = new VoiceActivitySegmenter({
    thresholdRms: 0.02,
    minSpeechMs: 200,
    silenceEndMs: 800,
    maxUtteranceMs: 1000,
  });

  // Muted speech is discarded
  assert.equal(vad.push(makeConstantChunk(350, 0.2), { muted: true }), null);
  assert.equal(vad.flush(), null);

  // Unmuted speech can be flushed before silenceEndMs
  assert.equal(vad.push(makeConstantChunk(300, 0.2), { muted: false }), null);
  const flushed = vad.flush();
  assert.ok(flushed instanceof Float32Array);
  assert.equal(flushed.length, 4800);

  // Long uninterrupted speech splits at maxUtteranceMs
  assert.equal(vad.push(makeConstantChunk(500, 0.2)), null);
  const split = vad.push(makeConstantChunk(600, 0.2));
  assert.ok(split instanceof Float32Array);
});

test("VoiceActivitySegmenter adapts threshold to steady background noise and still detects speech", () => {
  const vad = new VoiceActivitySegmenter({
    thresholdRms: 0.015,
    minSpeechMs: 200,
    silenceEndMs: 400,
    preRollMs: 100,
    adaptive: true,
    noiseMultiplier: 2.5,
  });

  // Ambient 0.013 room hum updates noiseFloor -> effectiveThreshold climbs > 0.03 and suppresses 0.025 fan noise
  for (let i = 0; i < 12; i++) {
    assert.equal(vad.push(makeConstantChunk(50, 0.013)), null);
  }
  assert.ok(vad.effectiveThreshold > 0.03);
  assert.equal(vad.push(makeConstantChunk(300, 0.025)), null);
  assert.equal(vad.speaking, false);

  // Actual louder speech triggers cleanly
  assert.equal(vad.push(makeConstantChunk(300, 0.1)), null);
  assert.equal(vad.speaking, true);
  const out = vad.push(makeConstantChunk(450, 0.013));
  assert.ok(out instanceof Float32Array);
});

test("normalizeUtterance boosts quiet speech cleanly while cleanWhisperTranscript filters hallucinations", () => {
  const quiet = makeConstantChunk(50, 0.1);
  const boosted = normalizeUtterance(quiet);
  assert.ok(Math.abs(boosted[0] - 0.4) < 1e-6);

  const loud = makeConstantChunk(50, 0.85);
  const unchanged = normalizeUtterance(loud);
  assert.ok(Math.abs(unchanged[0] - 0.85) < 1e-6);

  assert.equal(cleanWhisperTranscript("[BLANK_AUDIO] (music) ♪"), "");
  assert.equal(cleanWhisperTranscript("Thank you."), "");
  assert.equal(cleanWhisperTranscript("Thanks for watching!"), "");
  assert.equal(cleanWhisperTranscript("  Place dragon head.  "), "Place dragon head.");
});
