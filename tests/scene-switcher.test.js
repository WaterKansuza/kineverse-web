import test from "node:test";
import assert from "node:assert/strict";
import {
  ENGINE_STORAGE_KEY,
  THREE_ENV_STORAGE_KEY,
  THREE_ENVIRONMENTS,
  SceneHostSwitcher,
  readStoredEngine,
  writeStoredEngine,
  readStoredThreeEnv,
  writeStoredThreeEnv,
} from "../js/scene-switcher.js";

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, String(v)),
    map,
  };
}

test("engine and Three.js environment storage helpers validate and persist safely", () => {
  const storage = makeMemoryStorage();
  assert.equal(readStoredEngine(storage), "unity");
  assert.equal(readStoredThreeEnv(storage), "lab");
  assert.deepEqual(
    THREE_ENVIRONMENTS.map((e) => e.id),
    ["lab", "river", "studio"]
  );

  writeStoredEngine(storage, "invalid");
  assert.equal(storage.map.has(ENGINE_STORAGE_KEY), false);
  writeStoredEngine(storage, "three");
  assert.equal(readStoredEngine(storage), "three");

  writeStoredThreeEnv(storage, "space");
  assert.equal(storage.map.has(THREE_ENV_STORAGE_KEY), false);
  writeStoredThreeEnv(storage, "river");
  assert.equal(readStoredThreeEnv(storage), "river");
});

test("SceneHostSwitcher proxies commands, pauses outgoing host, and switches capabilities live", async () => {
  const calls = [];
  const makeHost = (kind, caps) => ({
    kind,
    capabilities: caps,
    selected: null,
    placed: new Map(),
    setPaused: (v) => calls.push(`${kind}:paused:${v}`),
    cancelTransientInput: () => calls.push(`${kind}:cancel`),
    setControlSource: (s) => calls.push(`${kind}:source:${s}`),
    setTheme: (t) => calls.push(`${kind}:theme:${t}`),
    setEnvironment: (e) => calls.push(`${kind}:env:${e}`),
    async performVoiceAction(a) {
      calls.push(`${kind}:voice:${a.type}`);
    },
  });

  const unity = makeHost("unity", { partsTray: true, progressiveReload: false, fullscreen: true });
  const three = makeHost("three", { partsTray: false, progressiveReload: true, fullscreen: false });

  const switcher = new SceneHostSwitcher({ initialHost: unity });
  assert.equal(switcher.kind, "unity");
  assert.equal(switcher.capabilities.partsTray, true);

  await switcher.performVoiceAction({ type: "top_view" });
  assert.equal(switcher.setHost(three), true);
  assert.equal(switcher.setHost(three), false);
  assert.equal(switcher.kind, "three");
  assert.equal(switcher.capabilities.progressiveReload, true);

  switcher.setTheme("dark");
  switcher.setEnvironment("studio");
  switcher.setControlSource("camera");
  await switcher.performVoiceAction({ type: "frame" });

  assert.deepEqual(calls, [
    "unity:voice:top_view",
    "unity:cancel",
    "unity:paused:true",
    "three:paused:false",
    "three:theme:dark",
    "three:env:studio",
    "three:source:camera",
    "three:voice:frame",
  ]);
});
