import test from "node:test";
import assert from "node:assert/strict";
import { createVoiceSession, canEarlyCommitInterim, extractRemainingTail } from "../js/voice-control.js";
import { isTextEcho, selectBestAlternative, evaluateAlwaysListenGate } from "../js/voice-nlu.js";
import { ThreeSceneHost } from "../js/three-scene-host.js";
import { SceneActionError } from "../js/unity-scene-host.js";

function makeUiStub() {
  return {
    heard: "",
    reply: "",
    engine: "",
    micActive: false,
    listening: false,
    spoken: [],
    setHeard(t) { this.heard = t; },
    setReply(t, eng) { this.reply = t + (eng === "AI" ? " (AI)" : ""); },
    setEngine(t) { this.engine = t; },
    setMicActive(a) { this.micActive = a; },
    setListening(on) { this.listening = on; },
    speakEnabled() { return true; },
  };
}

test("createVoiceSession defaults to local NLU without network fetches", async () => {
  const ui = makeUiStub();
  const actions = [];
  const busyTrace = [];
  const sceneHost = {
    async performVoiceAction(a) {
      actions.push(a);
    },
  };

  const voice = createVoiceSession({
    sceneHost,
    ui,
    onBusyChange: (b) => busyTrace.push(b),
    speakFn: (t) => ui.spoken.push(t),
  });

  assert.equal(ui.engine, "Bộ hiểu lệnh tại chỗ");
  await voice.handle("phóng to đầu rồng rồi xoay 180 độ");
  assert.deepEqual(actions.map((a) => a.type), ["scale", "rotate"]);
  assert.deepEqual(busyTrace, [true, false]);
  assert.equal(ui.spoken.length, 1);
});

test("createVoiceSession uses injected askAI only when local NLU returns null", async () => {
  const ui = makeUiStub();
  const executed = [];
  const voice = createVoiceSession({
    sceneHost: {
      async performVoiceAction(a) {
        executed.push(a);
      },
    },
    ui,
    askAI: async () => ({
      reply: "Đã xoay đầu rồng theo yêu cầu.",
      actions: [{ type: "rotate", part: 5, direction: "cw", amount: 90 }],
    }),
    speakFn: () => {},
  });

  await voice.handle("hãy tự động sắp xếp bố cục thật cân đối");
  assert.equal(executed.length, 1);
  assert.equal(executed[0].type, "rotate");
  assert.match(ui.reply, /\(AI\)/);
});

test("ThreeSceneHost executes voice actions across DragonScene3D pieces", async () => {
  const makeEntry = (id) => ({
    spec: { id },
    mesh: {
      position: { x: 0, y: 0.5, z: 0 },
      rotation: { y: 0 },
      scale: {
        x: 1,
        setScalar(v) { this.x = v; },
      },
    },
  });
  const head = makeEntry("dragon_head");
  const fakeDragon = {
    pieces: [head],
    selected: null,
    camera: { position: { set(x, y, z) { this.last = [x, y, z]; } } },
    controls: { target: { set() {} }, update() {} },
    _selectPiece(entry) { this.selected = entry; },
  };
  const host = new ThreeSceneHost(fakeDragon);

  await assert.rejects(
    () => host.performVoiceAction({ type: "rotate", part: null, amount: 90 }),
    SceneActionError
  );
  await host.performVoiceAction({ type: "place", part: 5 });
  assert.equal(fakeDragon.selected, head);
  await host.performVoiceAction({ type: "scale", part: null, direction: "up", amount: 25 });
  assert.equal(head.mesh.scale.x, 1.25);
  await host.performVoiceAction({ type: "rotate", part: null, direction: "ccw", amount: 180 });
  assert.ok(Math.abs(head.mesh.rotation.y - Math.PI) < 1e-6);
});

function createFakeSpeechRecognitionClass(instances, opts = {}) {
  return class FakeSpeechRecognition {
    constructor() {
      this.started = false;
      this.stopped = false;
      this.aborted = false;
      instances.push(this);
    }
    start() {
      if (opts.onStart) opts.onStart(this, instances.length);
      this.started = true;
    }
    stop() {
      this.stopped = true;
    }
    abort() {
      this.aborted = true;
    }
  };
}

test("single-shot voice stops cleanly after onend", () => {
  const ui = makeUiStub();
  const listeningCalls = [];
  ui.setListening = (on, keepOn) => listeningCalls.push([on, keepOn]);
  const instances = [];
  const voice = createVoiceSession({
    sceneHost: { async performVoiceAction() {} },
    ui,
    SpeechRecognitionCtor: createFakeSpeechRecognitionClass(instances),
    speakFn: () => {},
  });

  voice.startListening(false);
  instances[0].onaudiostart();
  instances[0].onend();
  assert.deepEqual(listeningCalls, [
    [true, false],
    [false, false],
  ]);
});

test("continuous voice auto-restarts across no-speech and silent onend without blinking, and aborts on stop", async () => {
  const ui = makeUiStub();
  const listeningCalls = [];
  ui.setListening = (on, keepOn) => {
    ui.listening = on;
    listeningCalls.push([on, keepOn]);
  };
  const instances = [];
  const voice = createVoiceSession({
    sceneHost: { async performVoiceAction() {} },
    ui,
    SpeechRecognitionCtor: createFakeSpeechRecognitionClass(instances),
    restartDelayMs: 5,
    speakFn: () => {},
  });

  voice.startListening(true);
  assert.equal(instances.length, 1);
  assert.deepEqual(listeningCalls, [[true, true]]);
  const initialReply = ui.reply;

  // Browser fires no-speech and silent onend -> silently restarts without overwriting reply or blinking UI
  instances[0].onaudiostart();
  instances[0].onerror({ error: "no-speech" });
  instances[0].onend();
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(instances.length, 2);
  assert.equal(ui.reply, initialReply);
  assert.deepEqual(listeningCalls, [[true, true]]);

  // Explicit toggle off aborts active handle and cancels any pending restart
  voice.startListening(true);
  assert.equal(instances[1].aborted, true);
  assert.deepEqual(listeningCalls, [
    [true, true],
    [false, false],
  ]);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(instances.length, 2);
});

test("continuous voice stays ON and retries across transient network, aborted, rapid onend, and start() errors", async () => {
  const ui = makeUiStub();
  const listeningCalls = [];
  ui.setListening = (on, keepOn) => listeningCalls.push([on, keepOn]);
  const instances = [];
  let throwOnce = true;

  const voice = createVoiceSession({
    sceneHost: { async performVoiceAction() {} },
    ui,
    SpeechRecognitionCtor: createFakeSpeechRecognitionClass(instances, {
      onStart(_inst, count) {
        if (count === 3 && throwOnce) {
          throwOnce = false;
          throw new Error("InvalidStateError");
        }
      },
    }),
    restartDelayMs: 5,
    maxBackoffMs: 20,
    speakFn: () => {},
  });

  voice.startListening(true);
  // 1st instance hits transient network error + onend -> stays ON and schedules retry
  instances[0].onerror({ error: "network" });
  instances[0].onend();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(instances.length, 2);
  assert.match(ui.reply, /nối lại/);

  // 2nd instance hits aborted + rapid onend -> stays ON and retries -> 3rd throws in start() -> retries to 4th!
  instances[1].onerror({ error: "aborted" });
  instances[1].onend();
  await new Promise((r) => setTimeout(r, 110));
  assert.ok(instances.length >= 4);
  assert.deepEqual(listeningCalls, [[true, true]]);

  voice.stopListening();
});

test("continuous voice stops ONLY on unrecoverable permission/hardware errors", async () => {
  for (const errCode of ["not-allowed", "service-not-allowed", "audio-capture", "language-not-supported"]) {
    const ui = makeUiStub();
    const listeningCalls = [];
    ui.setListening = (on, keepOn) => listeningCalls.push([on, keepOn]);
    const instances = [];
    const voice = createVoiceSession({
      sceneHost: { async performVoiceAction() {} },
      ui,
      SpeechRecognitionCtor: createFakeSpeechRecognitionClass(instances),
      restartDelayMs: 5,
      speakFn: () => {},
    });

    voice.startListening(true);
    instances[0].onerror({ error: errCode });
    instances[0].onend();
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(instances.length, 1);
    assert.deepEqual(listeningCalls, [
      [true, true],
      [false, false],
    ]);
  }
});

test("continuous voice ignores TTS echo while speaking and resumes afterwards", async () => {
  const ui = makeUiStub();
  const executed = [];
  const instances = [];
  let speaking = true;

  const voice = createVoiceSession({
    sceneHost: {
      async performVoiceAction(a) {
        executed.push(a);
      },
    },
    ui,
    SpeechRecognitionCtor: createFakeSpeechRecognitionClass(instances),
    isSpeakingFn: () => speaking,
    speakFn: () => {},
  });

  voice.startListening(true);
  const makeResultEvent = (text) => ({
    resultIndex: 0,
    results: [{ isFinal: true, 0: { transcript: text } }],
  });

  // While TTS is speaking, recognized transcript is ignored
  instances[0].onresult(makeResultEvent("xoay 90 độ"));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(executed.length, 0);

  // Once TTS ends, recognized command executes
  speaking = false;
  instances[0].onresult(makeResultEvent("xoay 90 độ"));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(executed.length, 1);
  assert.equal(executed[0].type, "rotate");

  voice.stopListening();
});

function createFakeWhisperStt() {
  const stt = {
    isReady: false,
    isRunning: false,
    startCalls: [],
    stopCalls: 0,
    callbacks: null,
    async start(cb) {
      stt.isRunning = true;
      stt.callbacks = cb;
      stt.startCalls.push({ continuous: cb.continuous });
    },
    stop() {
      stt.isRunning = false;
      stt.stopCalls += 1;
    },
    emitReady() {
      stt.isReady = true;
      stt.callbacks?.onReady?.();
    },
    emitTranscript(text) {
      stt.callbacks?.onTranscript?.(text);
    },
    emitEnd() {
      stt.isRunning = false;
      stt.callbacks?.onEnd?.();
    },
  };
  return stt;
}

test("hybrid voice fails over from Web Speech to Whisper after persistent network error in continuous mode", async () => {
  const ui = makeUiStub();
  const listeningCalls = [];
  ui.setListening = (on, keepOn) => listeningCalls.push([on, keepOn]);
  const instances = [];
  const whisper = createFakeWhisperStt();
  const executed = [];

  const voice = createVoiceSession({
    sceneHost: {
      async performVoiceAction(a) {
        executed.push(a);
      },
    },
    ui,
    SpeechRecognitionCtor: createFakeSpeechRecognitionClass(instances),
    whisperStt: whisper,
    maxWebSpeechNetworkRetries: 1,
    restartDelayMs: 5,
    speakFn: () => {},
  });

  assert.equal(voice.sttBackend, "webspeech");
  voice.startListening(true);

  // 1st network error retries Web Speech once
  instances[0].onerror({ error: "network" });
  instances[0].onend();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(instances.length, 2);
  assert.equal(voice.sttBackend, "webspeech");

  // 2nd network error switches permanently to Whisper while keeping continuous listening ON
  instances[1].onerror({ error: "network" });
  assert.equal(voice.sttBackend, "whisper");
  assert.equal(whisper.startCalls.length, 1);
  assert.equal(whisper.startCalls[0].continuous, true);
  assert.deepEqual(listeningCalls, [[true, true]]);

  whisper.emitReady();
  whisper.emitTranscript("xoay 90 độ");
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(executed.length, 1);
  assert.equal(executed[0].type, "rotate");

  // Explicit stop shuts down Whisper cleanly
  voice.stopListening();
  assert.equal(whisper.stopCalls, 1);
  assert.deepEqual(listeningCalls, [
    [true, true],
    [false, false],
  ]);
});

test("hybrid voice uses Whisper directly when SpeechRecognition is unavailable and on service-not-allowed", async () => {
  const ui1 = makeUiStub();
  const whisper1 = createFakeWhisperStt();
  const voiceNoWs = createVoiceSession({
    sceneHost: { async performVoiceAction() {} },
    ui: ui1,
    SpeechRecognitionCtor: null,
    whisperStt: whisper1,
    speakFn: () => {},
  });
  assert.equal(voiceNoWs.supported, true);
  assert.equal(voiceNoWs.sttBackend, "whisper");
  voiceNoWs.startListening(false);
  assert.equal(whisper1.startCalls.length, 1);
  assert.equal(whisper1.startCalls[0].continuous, false);
  whisper1.emitEnd();

  const ui2 = makeUiStub();
  const instances = [];
  const whisper2 = createFakeWhisperStt();
  const voiceBlocked = createVoiceSession({
    sceneHost: { async performVoiceAction() {} },
    ui: ui2,
    SpeechRecognitionCtor: createFakeSpeechRecognitionClass(instances),
    whisperStt: whisper2,
    speakFn: () => {},
  });
  voiceBlocked.startListening(true);
  instances[0].onerror({ error: "service-not-allowed" });
  assert.equal(voiceBlocked.sttBackend, "whisper");
  assert.equal(whisper2.startCalls.length, 1);
  voiceBlocked.stopListening();
});

test("regression: onaudiostart before network error does not reset networkRetries and fails over to Whisper", async () => {
  const ui = makeUiStub();
  const instances = [];
  const whisper = createFakeWhisperStt();
  const store = new Map();
  const storage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
  };

  const voice = createVoiceSession({
    sceneHost: { async performVoiceAction() {} },
    ui,
    SpeechRecognitionCtor: createFakeSpeechRecognitionClass(instances),
    whisperStt: whisper,
    maxWebSpeechNetworkRetries: 1,
    restartDelayMs: 5,
    storage,
    speakFn: () => {},
  });

  voice.startListening(true);
  // Real browser sequence: mic opens (onaudiostart), then cloud socket fails (network)
  instances[0].onaudiostart();
  instances[0].onerror({ error: "network" });
  instances[0].onend();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(instances.length, 2);
  assert.equal(voice.sttBackend, "webspeech");

  // Second attempt also opens mic (onaudiostart) then fails with network -> MUST fail over to Whisper
  instances[1].onaudiostart();
  instances[1].onerror({ error: "network" });
  assert.equal(voice.sttBackend, "whisper");
  assert.equal(whisper.startCalls.length, 1);
  assert.equal(store.get("spacemotion.sttBackend"), "whisper");

  voice.stopListening();
});

test("setSttBackend switches live while active and persists preference in storage", () => {
  const ui = makeUiStub();
  const instances = [];
  const whisper = createFakeWhisperStt();
  const backendEvents = [];
  const store = new Map();
  const storage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
  };

  const voice = createVoiceSession({
    sceneHost: { async performVoiceAction() {} },
    ui,
    SpeechRecognitionCtor: createFakeSpeechRecognitionClass(instances),
    whisperStt: whisper,
    onBackendChange: (b) => backendEvents.push(b),
    storage,
    speakFn: () => {},
  });

  voice.startListening(true);
  assert.equal(voice.sttBackend, "webspeech");

  // Manual toggle while active stops Web Speech and starts Whisper in continuous mode
  assert.equal(voice.setSttBackend("whisper"), true);
  assert.equal(voice.sttBackend, "whisper");
  assert.equal(instances[0].aborted, true);
  assert.equal(whisper.startCalls.length, 1);
  assert.equal(whisper.startCalls[0].continuous, true);
  assert.equal(store.get("spacemotion.sttBackend"), "whisper");
  assert.deepEqual(backendEvents, ["webspeech", "whisper"]);

  voice.stopListening();
});

test("VoiceSession supports independent listenLang and replyLang toggles with persistence and Whisper routing", async () => {
  const ui = makeUiStub();
  const instances = [];
  const executed = [];
  const spokenLangs = [];
  const langEvents = [];
  const store = new Map();
  const storage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
  };

  const whisper = {
    isReady: false,
    isRunning: false,
    startCalls: [],
    stopCalls: 0,
    callbacks: null,
    async start(cb) {
      whisper.isRunning = true;
      whisper.callbacks = cb;
      whisper.startCalls.push({ continuous: cb.continuous, lang: cb.lang });
    },
    stop() {
      whisper.isRunning = false;
      whisper.stopCalls += 1;
    },
  };

  const voice = createVoiceSession({
    sceneHost: {
      async performVoiceAction(a) {
        executed.push(a);
      },
    },
    ui,
    defaultListenLang: "en",
    defaultReplyLang: "vi",
    SpeechRecognitionCtor: createFakeSpeechRecognitionClass(instances),
    whisperStt: whisper,
    onLangChange: (e) => langEvents.push(e),
    storage,
    speakFn: (text, lang) => spokenLangs.push({ text, lang }),
  });

  // 1. Cross mode: listen EN, reply VI
  voice.startListening(true);
  assert.equal(instances[0].lang, "en-US");
  await voice.handle("scale up dragon head");
  assert.equal(executed[0].type, "scale");
  assert.equal(spokenLangs[0].lang, "vi");
  assert.match(ui.reply, /Phóng to đầu rồng 25%/);

  // 2. Switch replyLang -> en (does not restart active listening)
  assert.equal(voice.setReplyLang("en"), true);
  assert.equal(voice.replyLang, "en");
  assert.equal(store.get("spacemotion.voiceReplyLang"), "en");
  await voice.handle("rotate 90 degrees");
  assert.equal(spokenLangs[1].lang, "en");
  assert.match(ui.reply, /Rotate selected part 90° clockwise/);

  // 3. Switch listenLang -> vi while active restarts Web Speech with vi-VN
  assert.equal(voice.setListenLang("vi"), true);
  assert.equal(voice.listenLang, "vi");
  assert.equal(store.get("spacemotion.voiceListenLang"), "vi");
  assert.equal(instances.length, 2);
  assert.equal(instances[1].lang, "vi-VN");

  // 4. Switch to Whisper inherits active listenLang ("vi"), then back to "en"
  voice.setSttBackend("whisper");
  assert.equal(whisper.startCalls[0].lang, "vi");
  voice.setListenLang("en");
  assert.equal(whisper.startCalls[1].lang, "en");
  assert.ok(langEvents.length >= 4);

  voice.stopListening();
});

test("canEarlyCommitInterim accepts complete single commands and rejects incomplete/connector phrases", () => {
  assert.equal(canEarlyCommitInterim("scale up dragon head"), true);
  assert.equal(canEarlyCommitInterim("top view"), true);
  assert.equal(canEarlyCommitInterim("place dragon head"), true);
  assert.equal(canEarlyCommitInterim("phóng to đầu rồng"), true);

  assert.equal(canEarlyCommitInterim("scale up dragon head and"), false);
  assert.equal(canEarlyCommitInterim("phóng to đầu rồng rồi"), false);
  assert.equal(canEarlyCommitInterim("place dragon"), false);
  assert.equal(canEarlyCommitInterim("rotate"), false);
  assert.equal(canEarlyCommitInterim("rotate three hundred"), false);
});

test("extractRemainingTail deduplicates committed command and extracts continuation clause", () => {
  assert.equal(extractRemainingTail("scale up dragon head", "scale up dragon head"), "");
  assert.equal(
    extractRemainingTail("scale up dragon head and then rotate 360 degrees", "scale up dragon head"),
    "rotate 360 degrees"
  );
  assert.equal(
    extractRemainingTail("phóng to đầu rồng rồi xoay 180 độ", "phóng to đầu rồng"),
    "xoay 180 do"
  );
});

test("Web Speech interimResults early-commits complete command, skips duplicate final, and runs trailing tail", async () => {
  const ui = makeUiStub();
  const heardEvents = [];
  ui.setHeard = (t, meta) => {
    ui.heard = t;
    heardEvents.push({ t, interim: Boolean(meta?.interim) });
  };
  const executed = [];
  const earconCalls = [];
  const stateEvents = [];
  const instances = [];

  const voice = createVoiceSession({
    sceneHost: {
      async performVoiceAction(a) {
        executed.push(a);
      },
    },
    ui,
    SpeechRecognitionCtor: createFakeSpeechRecognitionClass(instances),
    earlyCommitMs: 15,
    earcon: {
      playStart: () => earconCalls.push("start"),
      playCommit: () => earconCalls.push("commit"),
      playError: () => earconCalls.push("error"),
    },
    onVoiceState: (s) => stateEvents.push(s.state),
    speakFn: () => {},
  });

  // 1. Single-shot: interim triggers early-commit + inst.stop(), matching final does not re-run
  voice.startListening(false);
  assert.equal(instances[0].interimResults, true);
  instances[0].onresult({
    resultIndex: 0,
    results: [{ isFinal: false, 0: { transcript: "scale up dragon head" } }],
  });
  assert.equal(heardEvents.at(-1).interim, true);
  await new Promise((r) => setTimeout(r, 35));
  assert.equal(executed.length, 1);
  assert.equal(executed[0].type, "scale");
  assert.equal(instances[0].stopped, true);

  // Matching final arrives -> deduplicated
  instances[0].onresult({
    resultIndex: 0,
    results: [{ isFinal: true, 0: { transcript: "scale up dragon head" } }],
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(executed.length, 1);
  assert.deepEqual(earconCalls, ["start", "commit"]);
  assert.ok(stateEvents.includes("interim"));
  assert.ok(stateEvents.includes("executing"));
  assert.ok(stateEvents.includes("done"));
  instances[0].onend();

  // 2. Continuous mode: early-commit runs first clause, trailing clause runs when final arrives
  voice.startListening(true);
  instances[1].onresult({
    resultIndex: 0,
    results: [{ isFinal: false, 0: { transcript: "place dragon head" } }],
  });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(executed.length, 2);
  assert.equal(executed[1].type, "place");

  instances[1].onresult({
    resultIndex: 0,
    results: [{ isFinal: true, 0: { transcript: "place dragon head and then rotate 90 degrees" } }],
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(executed.length, 3);
  assert.equal(executed[2].type, "rotate");
  voice.stopListening();
});

test("single-shot stop commits buffered Whisper speech instead of dropping audio", async () => {
  const ui = makeUiStub();
  const executed = [];
  const states = [];
  let committed = 0;

  const whisper = {
    isReady: true,
    isRunning: false,
    callbacks: null,
    async start(cb) {
      whisper.isRunning = true;
      whisper.callbacks = cb;
    },
    hasBufferedSpeech() {
      return true;
    },
    commitAndStop() {
      committed += 1;
      whisper.callbacks?.onTranscribing?.(true);
      whisper.callbacks?.onTranscript?.("top view");
      whisper.callbacks?.onTranscribing?.(false);
      whisper.isRunning = false;
      whisper.callbacks?.onEnd?.();
      return true;
    },
    stop() {
      whisper.isRunning = false;
    },
  };

  const voice = createVoiceSession({
    sceneHost: {
      async performVoiceAction(a) {
        executed.push(a);
      },
    },
    ui,
    SpeechRecognitionCtor: null,
    whisperStt: whisper,
    onVoiceState: (s) => states.push(s.state),
    speakFn: () => {},
  });

  voice.startListening(false);
  // Clicking stop while speech is buffered commits instead of aborting
  voice.startListening(false);
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(committed, 1);
  assert.equal(executed.length, 1);
  assert.equal(executed[0].type, "top_view");
  assert.ok(states.includes("transcribing"));
  assert.ok(states.includes("done"));
});

test("Always Listen Web Speech executes multiple back-to-back commands, recovers HUD to listening, and clears early-commit even if TTS overlaps isFinal", async () => {
  const ui = makeUiStub();
  const listeningCalls = [];
  ui.setListening = (on, keepOn) => listeningCalls.push([on, keepOn]);
  const executed = [];
  const stateLog = [];
  const instances = [];
  let speaking = false;

  const voice = createVoiceSession({
    sceneHost: {
      placed: new Map(),
      async performVoiceAction(a) {
        executed.push(a);
      },
    },
    ui,
    SpeechRecognitionCtor: createFakeSpeechRecognitionClass(instances),
    isSpeakingFn: () => speaking,
    earlyCommitMs: 15,
    continuousResumeHudMs: 30,
    restartDelayMs: 5,
    onVoiceState: (s) => stateLog.push({ state: s.state, continuous: s.continuous, lastActions: s.lastActions }),
    speakFn: () => {},
  });

  voice.startListening(true);
  assert.equal(stateLog.at(-1).state, "listening");
  assert.equal(stateLog.at(-1).continuous, true);

  // Utterance 1 via interim early-commit (resultIndex 0)
  instances[0].onresult({
    resultIndex: 0,
    results: [{ isFinal: false, 0: { transcript: "place dragon head" } }],
  });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(executed.length, 1);
  assert.equal(executed[0].type, "place");
  assert.equal(stateLog.at(-1).state, "done");
  assert.equal(stateLog.at(-1).continuous, true);

  // Simulate TTS echo guard active when isFinal arrives for resultIndex 0
  speaking = true;
  instances[0].onresult({
    resultIndex: 0,
    results: [{ isFinal: true, 0: { transcript: "place dragon head" } }],
  });

  // Wait for continuousResumeHudMs -> HUD automatically returns to listening!
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(stateLog.at(-1).state, "listening");
  assert.equal(stateLog.at(-1).continuous, true);
  assert.equal(stateLog.at(-1).lastActions?.[0]?.type, "place");

  // TTS finishes; user speaks command 2 (same or new command) at resultIndex 1
  speaking = false;
  instances[0].onresult({
    resultIndex: 1,
    results: [
      { isFinal: true, 0: { transcript: "place dragon head" } },
      { isFinal: false, 0: { transcript: "scale up dragon head" } },
    ],
  });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(executed.length, 2);
  assert.equal(executed[1].type, "scale");

  // Duplicate isFinal for resultIndex 1 arrives when TTS is quiet -> must NOT clear resume timer
  instances[0].onresult({
    resultIndex: 1,
    results: [
      { isFinal: true, 0: { transcript: "place dragon head" } },
      { isFinal: true, 0: { transcript: "scale up dragon head" } },
    ],
  });
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(stateLog.at(-1).state, "listening");

  // Command 3 via direct final at resultIndex 2
  instances[0].onresult({
    resultIndex: 2,
    results: [
      { isFinal: true, 0: { transcript: "place dragon head" } },
      { isFinal: true, 0: { transcript: "scale up dragon head" } },
      { isFinal: true, 0: { transcript: "rotate 90 degrees" } },
    ],
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(executed.length, 3);
  assert.equal(executed[2].type, "rotate");
  assert.deepEqual(listeningCalls, [[true, true]]);

  voice.stopListening();
  assert.equal(stateLog.at(-1).state, "idle");
});

test("Always Listen Whisper executes multiple commands and recovers HUD from empty hallucinations", async () => {
  const ui = makeUiStub();
  const executed = [];
  const stateLog = [];

  const whisper = createFakeWhisperStt();
  const voice = createVoiceSession({
    sceneHost: {
      async performVoiceAction(a) {
        executed.push(a);
      },
    },
    ui,
    SpeechRecognitionCtor: null,
    whisperStt: whisper,
    continuousResumeHudMs: 25,
    onVoiceState: (s) => stateLog.push({ state: s.state, continuous: s.continuous, speaking: s.speaking }),
    speakFn: () => {},
  });

  voice.startListening(true);
  whisper.emitReady();

  // Command 1
  whisper.callbacks.onMicActive(true);
  whisper.callbacks.onTranscribing(true);
  whisper.emitTranscript("place dragon head");
  whisper.callbacks.onTranscribing(false);
  await new Promise((r) => setTimeout(r, 40));

  assert.equal(executed.length, 1);
  assert.equal(executed[0].type, "place");
  assert.equal(stateLog.at(-1).state, "listening");
  assert.equal(stateLog.at(-1).continuous, true);

  // Empty/hallucinated decode -> no transcript -> must immediately return to listening
  whisper.callbacks.onMicActive(true);
  whisper.callbacks.onTranscribing(true);
  whisper.callbacks.onTranscribing(false);
  assert.equal(stateLog.at(-1).state, "listening");

  // Command 2
  whisper.callbacks.onMicActive(true);
  whisper.callbacks.onTranscribing(true);
  whisper.emitTranscript("scale up dragon head");
  whisper.callbacks.onTranscribing(false);
  await new Promise((r) => setTimeout(r, 40));

  assert.equal(executed.length, 2);
  assert.equal(executed[1].type, "scale");
  assert.equal(stateLog.at(-1).state, "listening");

  voice.stopListening();
});

test("Always Listen silently ignores non-command chatter without error TTS or error earcon", async () => {
  const ui = makeUiStub();
  const executed = [];
  const spoken = [];
  const earconCalls = [];
  const stateLog = [];
  const instances = [];

  const voice = createVoiceSession({
    sceneHost: {
      async performVoiceAction(a) {
        executed.push(a);
      },
    },
    ui,
    SpeechRecognitionCtor: createFakeSpeechRecognitionClass(instances),
    earcon: {
      playStart: () => earconCalls.push("start"),
      playCommit: () => earconCalls.push("commit"),
      playError: () => earconCalls.push("error"),
    },
    onVoiceState: (s) => stateLog.push(s),
    speakFn: (t) => spoken.push(t),
  });

  voice.startListening(true);
  // Random background sentence + low-coverage sentence containing stray verb ("di")
  instances[0].onresult({
    resultIndex: 0,
    results: [{ isFinal: true, 0: { transcript: "hôm nay thời tiết ngoài trời đẹp quá" } }],
  });
  instances[0].onresult({
    resultIndex: 1,
    results: [
      { isFinal: true, 0: { transcript: "hôm nay thời tiết ngoài trời đẹp quá" } },
      { isFinal: true, 0: { transcript: "chiều nay mình đi cà phê với bạn rồi về sớm" } },
    ],
  });
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(executed.length, 0);
  assert.equal(spoken.length, 0);
  assert.ok(!earconCalls.includes("error"));
  assert.equal(stateLog.at(-1).state, "listening");
  voice.stopListening();

  // Direct/push-to-talk still reports unrecognized commands normally
  await voice.handle("hôm nay thời tiết ngoài trời đẹp quá");
  assert.equal(spoken.length, 1);
  assert.ok(earconCalls.includes("error"));

  // Gate helper respects attention window vs strict gate
  assert.equal(
    evaluateAlwaysListenGate("hôm nay mọi người hãy phóng to đầu rồng", { actions: [{ type: "scale" }] }, { inAttentionWindow: false }).ok,
    false
  );
  assert.equal(
    evaluateAlwaysListenGate("phóng to đầu rồng", { actions: [{ type: "scale" }] }, { inAttentionWindow: false }).ok,
    true
  );
});

test("post-TTS holdoff and isTextEcho block self-TTS leakage without blocking new commands", async () => {
  const ui = makeUiStub();
  const executed = [];
  const instances = [];
  const now = Date.now();
  const mockTts = {
    isSpeaking: false,
    lastEndedAt: now - 50,
    lastSpokenText: "Phóng to đầu rồng 25%.",
    async speak() { return true; },
    stop() {},
  };

  assert.equal(isTextEcho("đầu rồng 25%", "Phóng to đầu rồng 25%."), true);
  assert.equal(isTextEcho("xoay đầu rồng 90 độ", "Phóng to đầu rồng 25%."), false);

  const voice = createVoiceSession({
    sceneHost: {
      async performVoiceAction(a) {
        executed.push(a);
      },
    },
    ui,
    SpeechRecognitionCtor: createFakeSpeechRecognitionClass(instances),
    tts: mockTts,
    ttsHoldoffMs: 300,
    defaultListenLang: "vi",
    defaultReplyLang: "vi",
  });

  voice.startListening(true);
  // 1. Inside 300ms holdoff window -> dropped even for valid command
  instances[0].onresult({
    resultIndex: 0,
    results: [{ isFinal: true, 0: { transcript: "xoay đầu rồng 90 độ" } }],
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(executed.length, 0);

  // 2. Past holdoff, but transcript is partial echo of lastSpokenText -> dropped by isTextEcho
  mockTts.lastEndedAt = Date.now() - 500;
  instances[0].onresult({
    resultIndex: 1,
    results: [
      { isFinal: true, 0: { transcript: "xoay đầu rồng 90 độ" } },
      { isFinal: true, 0: { transcript: "đầu rồng 25%" } },
    ],
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(executed.length, 0);

  // 3. Past holdoff and genuinely different command -> executes!
  instances[0].onresult({
    resultIndex: 2,
    results: [
      { isFinal: true, 0: { transcript: "xoay đầu rồng 90 độ" } },
      { isFinal: true, 0: { transcript: "đầu rồng 25%" } },
      { isFinal: true, 0: { transcript: "xoay đầu rồng 90 độ" } },
    ],
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(executed.length, 1);
  assert.equal(executed[0].type, "rotate");
  voice.stopListening();
});

test("selectBestAlternative enforces rank penalty, exact-only rescue, number safety, and maxAlternatives cap", async () => {
  // Rank 1 exact rescues empty/nonsense rank 0
  const rescued = selectBestAlternative(["blah blah", "top view"], { replyLang: "en", continuous: false });
  assert.equal(rescued.rank, 1);
  assert.equal(rescued.exact, true);
  assert.equal(rescued.plan.actions[0].type, "top_view");

  // Continuous caps at 2 alternatives (rank 2 ignored), push-to-talk uses up to 3
  const capped = selectBestAlternative(["alpha beta", "gamma delta", "top view"], { continuous: true });
  assert.equal(capped.plan, null);
  const fullPtt = selectBestAlternative(["alpha beta", "gamma delta", "top view"], { continuous: false });
  assert.equal(fullPtt.rank, 2);
  assert.equal(fullPtt.plan.actions[0].type, "top_view");

  // Reject fuzzy-only alternatives in rank > 0
  const fuzzyAlt = selectBestAlternative(["random text", "enlarg dragon head"], { continuous: false });
  assert.equal(fuzzyAlt.plan, null);

  // Contradicting numbers in rank > 0 never override rank 0 number
  const numSafe = selectBestAlternative(["xoay 90 gì đó", "xoay 19 độ"], { replyLang: "vi", continuous: false });
  assert.equal(numSafe.rank, 0);
  assert.equal(numSafe.plan.actions[0].amount, 90);

  // Verify SpeechRecognition.maxAlternatives configuration per mode
  const instances = [];
  const voice = createVoiceSession({
    sceneHost: { async performVoiceAction() {} },
    ui: makeUiStub(),
    SpeechRecognitionCtor: createFakeSpeechRecognitionClass(instances),
    speakFn: () => {},
  });
  voice.startListening(false);
  assert.equal(instances[0].maxAlternatives, 3);
  voice.stopListening();
  voice.startListening(true);
  assert.equal(instances[1].maxAlternatives, 2);
  voice.stopListening();
});

test("canEarlyCommitInterim blocks bare trailing numbers and compound prefixes; numeric interims require 2 frames", async () => {
  assert.equal(canEarlyCommitInterim("rotate 90"), false);
  assert.equal(canEarlyCommitInterim("xoay 30"), false);
  assert.equal(canEarlyCommitInterim("rotate 90 degrees"), true);
  assert.equal(canEarlyCommitInterim("xoay 30 độ"), true);
  assert.equal(canEarlyCommitInterim("place bridge"), false);
  assert.equal(canEarlyCommitInterim("chon mat"), false);
  assert.equal(canEarlyCommitInterim("chon tru"), false);
  assert.equal(canEarlyCommitInterim("place bridge deck 2"), true);

  const executed = [];
  const instances = [];
  const voice = createVoiceSession({
    sceneHost: {
      async performVoiceAction(a) {
        executed.push(a);
      },
    },
    ui: makeUiStub(),
    SpeechRecognitionCtor: createFakeSpeechRecognitionClass(instances),
    earlyCommitMs: 15,
    speakFn: () => {},
  });

  voice.startListening(true);
  // 1st numeric interim should wait for 2nd consecutive confirmation
  instances[0].onresult({
    resultIndex: 0,
    results: [{ isFinal: false, 0: { transcript: "rotate 90 degrees" } }],
  });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(executed.length, 0);

  // 2nd consecutive matching interim confirms and triggers early-commit
  instances[0].onresult({
    resultIndex: 0,
    results: [{ isFinal: false, 0: { transcript: "rotate 90 degrees" } }],
  });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(executed.length, 1);
  assert.equal(executed[0].type, "rotate");
  assert.equal(executed[0].amount, 90);
  voice.stopListening();
});
