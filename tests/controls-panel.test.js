import test from "node:test";
import assert from "node:assert/strict";
import { ControlsPanelModel } from "../js/controls-panel.js";

test("ControlsPanelModel defaults to unpinned and closed", () => {
  const m = new ControlsPanelModel();
  assert.equal(m.open, false);
  assert.equal(m.pinned, false);
  assert.equal(m.isDocked(), false);
});

test("ControlsPanelModel initialPinned opens docked and ignores outside click and Escape", () => {
  const m = new ControlsPanelModel({ initialPinned: true });
  assert.equal(m.open, true);
  assert.equal(m.pinned, true);
  assert.equal(m.isDocked(), true);

  assert.equal(m.handleOutsideClick(), false);
  assert.equal(m.open, true);

  assert.equal(m.handleEscape({ unityExpanded: false }), false);
  assert.equal(m.open, true);
});

test("ControlsPanelModel closes on outside click and Escape only when unpinned", () => {
  const m = new ControlsPanelModel();
  m.toggleOpen();
  assert.equal(m.open, true);
  assert.equal(m.isDocked(), false);

  assert.equal(m.handleEscape({ unityExpanded: true }), false);
  assert.equal(m.open, true);

  assert.equal(m.handleEscape({ unityExpanded: false }), true);
  assert.equal(m.open, false);

  m.toggleOpen();
  assert.equal(m.handleOutsideClick(), true);
  assert.equal(m.open, false);
});

test("ControlsPanelModel togglePin docks when pinning and collapses docked column when closed", () => {
  const m = new ControlsPanelModel();
  assert.equal(m.togglePin(), true);
  assert.equal(m.open, true);
  assert.equal(m.isDocked(), true);

  m.close();
  assert.equal(m.open, false);
  assert.equal(m.isDocked(), false);

  m.toggleOpen();
  assert.equal(m.isDocked(), true);

  assert.equal(m.togglePin(), false);
  assert.equal(m.isDocked(), false);
  assert.equal(m.open, true);
});
