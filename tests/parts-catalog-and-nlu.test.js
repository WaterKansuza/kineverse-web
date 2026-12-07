import test from "node:test";
import assert from "node:assert/strict";
import { PARTS, partByIndex, partName } from "../js/parts-catalog.js";
import { parseCommand, describeOne } from "../js/voice-nlu.js";

test("canonical PARTS catalog defines 8 contiguous parts with threePieceId", () => {
  assert.equal(PARTS.length, 8);
  PARTS.forEach((p, idx) => {
    assert.equal(p.index, idx);
    assert.ok(p.label.length > 0);
    assert.ok(p.name.length > 0);
    assert.ok(p.threePieceId.length > 0);
    assert.ok(Array.isArray(p.aliases) && p.aliases.length > 0);
  });
  assert.equal(partName(5), "đầu rồng");
  assert.equal(partByIndex(4)?.threePieceId, "pillars");
});

test("voice-nlu parses multi-clause Vietnamese commands and pronoun carry-over", () => {
  const res = parseCommand("phóng to đầu rồng rồi xoay nó 360 độ");
  assert.ok(res);
  assert.equal(res.actions.length, 2);
  assert.deepEqual(
    res.actions.map((a) => ({ type: a.type, part: a.part, amount: a.amount, direction: a.direction })),
    [
      { type: "scale", part: 5, amount: 25, direction: "up" },
      { type: "rotate", part: 5, amount: 360, direction: "cw" },
    ]
  );
  assert.match(res.reply, /Phóng to đầu rồng 25%/);
});

test("voice-nlu strips part name before directional parsing and rejects missing objects", () => {
  const moveTail = parseCommand("di chuyển đuôi rồng sang trái");
  assert.equal(moveTail?.actions[0].part, 7);
  assert.equal(moveTail?.actions[0].direction, "left");

  const missing = parseCommand("đặt toa tàu");
  assert.equal(missing?.actions[0].type, "none");
  assert.equal(missing?.actions[0].missing, "toa tàu");
  assert.match(describeOne(missing.actions[0]), /không có "toa tàu"/);
});
