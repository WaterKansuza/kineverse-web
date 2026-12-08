import test from "node:test";
import assert from "node:assert/strict";
import { createVoiceEarcon } from "../js/voice-earcon.js";
import { createVoiceHud, getFollowupSuggestions } from "../js/voice-hud.js";

test("getFollowupSuggestions returns contextual EN and VI next-step commands", () => {
  assert.deepEqual(getFollowupSuggestions({ listenLang: "en", hasPlaced: false }), [
    "Place dragon head",
    "Top view",
    "Open parts",
  ]);
  assert.deepEqual(getFollowupSuggestions({ actions: [{ type: "place" }], listenLang: "en" }), [
    "Scale up",
    "Rotate 360 degrees",
    "Move left",
  ]);
  assert.deepEqual(getFollowupSuggestions({ actions: [{ type: "scale" }], listenLang: "vi" }), [
    "Xoay 360 độ",
    "Về kích thước ban đầu",
    "Di chuyển sang trái",
  ]);
  assert.deepEqual(getFollowupSuggestions({ actions: [{ type: "rotate" }], listenLang: "en" }), [
    "Scale up",
    "Frame all",
    "Reset size",
  ]);
  assert.deepEqual(getFollowupSuggestions({ error: true, listenLang: "vi" }), [
    "Đặt đầu rồng",
    "Phóng to đầu rồng",
    "Nhìn từ trên xuống",
  ]);
});

test("createVoiceEarcon respects enabledFn and safely no-ops without AudioContext", () => {
  const silent = createVoiceEarcon({ AudioContextCtor: null });
  assert.equal(silent.playStart(), false);
  assert.equal(silent.playCommit(), false);
  assert.equal(silent.playError(), false);

  let enabled = false;
  let oscCount = 0;
  class FakeAudioContext {
    constructor() {
      this.currentTime = 1;
      this.destination = {};
      this.state = "running";
    }
    createOscillator() {
      oscCount += 1;
      return {
        type: "sine",
        frequency: { setValueAtTime() {} },
        connect() {},
        start() {},
        stop() {},
      };
    }
    createGain() {
      return {
        gain: {
          setValueAtTime() {},
          exponentialRampToValueAtTime() {},
        },
        connect() {},
      };
    }
  }

  const earcon = createVoiceEarcon({
    AudioContextCtor: FakeAudioContext,
    enabledFn: () => enabled,
  });

  assert.equal(earcon.playStart(), false);
  assert.equal(oscCount, 0);

  enabled = true;
  assert.equal(earcon.playStart(), true);
  assert.equal(oscCount, 2);
  assert.equal(earcon.playCommit(), true);
  assert.equal(oscCount, 3);
  assert.equal(earcon.playError(), true);
  assert.equal(oscCount, 5);
});

test("createVoiceHud manages state transitions, level clamping, chips, and auto-hide", async () => {
  const props = new Map();
  const rootEl = {
    hidden: true,
    dataset: { state: "idle" },
    style: { setProperty: (k, v) => props.set(k, v) },
    addEventListener() {},
    removeEventListener() {},
  };
  const statusEl = { textContent: "" };
  const textEl = { textContent: "", hidden: true };
  const barsEl = { dataset: {} };
  const chipsEl = { hidden: true, _chips: [] };

  const hud = createVoiceHud({
    rootEl,
    statusEl,
    textEl,
    barsEl,
    chipsEl,
    autoHideMs: 25,
    chipAutoHideMs: 30,
  });

  hud.setState("listening", { label: "Listening…", persistent: true });
  assert.equal(rootEl.hidden, false);
  assert.equal(rootEl.dataset.state, "listening");
  assert.equal(statusEl.textContent, "Listening…");
  assert.equal(textEl.hidden, true);

  hud.setLevel(1.8);
  assert.equal(props.get("--voice-level"), "1");
  assert.equal(barsEl.dataset.active, "true");

  hud.setState("done", {
    label: "✓ Done",
    text: "Scale up dragon head 25%.",
    suggestions: ["Rotate 360 degrees", "Reset size"],
  });
  assert.equal(rootEl.dataset.state, "done");
  assert.equal(textEl.hidden, false);
  assert.equal(chipsEl.hidden, false);
  assert.deepEqual(chipsEl._chips, ["Rotate 360 degrees", "Reset size"]);

  await new Promise((r) => setTimeout(r, 50));
  assert.equal(rootEl.hidden, true);
  assert.equal(rootEl.dataset.state, "idle");
  hud.destroy();
});
