import test from "node:test";
import assert from "node:assert/strict";
import { THEME_STORAGE_KEY, ThemeModel, bindThemeToggle } from "../js/theme.js";

test("ThemeModel defaults to light, validates inputs, and toggles cleanly", () => {
  const m = new ThemeModel();
  assert.equal(m.theme, "light");

  assert.equal(m.setTheme("invalid"), false);
  assert.equal(m.theme, "light");

  assert.equal(m.setTheme("dark"), true);
  assert.equal(m.theme, "dark");

  assert.equal(m.toggle(), "light");
  assert.equal(m.toggle(), "dark");
});

test("bindThemeToggle reads stored theme, updates DOM & storage, and notifies onChange", () => {
  const store = new Map([[THEME_STORAGE_KEY, "dark"]]);
  const storage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
  };

  const rootEl = { dataset: {}, style: {} };
  const labelEl = { textContent: "" };
  const listeners = new Map();
  const attrs = new Map();
  const toggleBtn = {
    title: "",
    setAttribute: (k, v) => attrs.set(k, v),
    querySelector: (sel) => (sel === ".btn-label" ? labelEl : null),
    addEventListener: (ev, fn) => listeners.set(ev, fn),
  };

  const changes = [];
  const ctrl = bindThemeToggle({
    toggleBtn,
    rootEl,
    storage,
    onChange: (t) => changes.push(t),
  });

  assert.equal(ctrl.theme, "dark");
  assert.equal(rootEl.dataset.theme, "dark");
  assert.equal(rootEl.style.colorScheme, "dark");
  assert.equal(attrs.get("aria-pressed"), "true");
  assert.equal(labelEl.textContent, "Tối");

  listeners.get("click")();
  assert.equal(ctrl.theme, "light");
  assert.equal(rootEl.dataset.theme, "light");
  assert.equal(store.get(THEME_STORAGE_KEY), "light");
  assert.equal(attrs.get("aria-pressed"), "false");
  assert.equal(labelEl.textContent, "Sáng");
  assert.deepEqual(changes, ["light"]);
});
