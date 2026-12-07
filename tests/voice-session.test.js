import test from "node:test";
import assert from "node:assert/strict";
import { createVoiceSession } from "../js/voice-control.js";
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
