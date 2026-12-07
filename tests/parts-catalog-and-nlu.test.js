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

test("voice-nlu supports English commands across all actions, numbers, and bilingual replies", () => {
  const multi = parseCommand("scale up dragon head and then rotate 360 degrees", { replyLang: "en" });
  assert.ok(multi);
  assert.equal(multi.actions.length, 2);
  assert.deepEqual(
    multi.actions.map((a) => ({ type: a.type, part: a.part, amount: a.amount, direction: a.direction })),
    [
      { type: "scale", part: 5, amount: 25, direction: "up" },
      { type: "rotate", part: 5, amount: 360, direction: "cw" },
    ]
  );
  assert.equal(multi.reply, "Scale up dragon head 25%, then rotate dragon head 360° clockwise.");

  // Cross-language: English command -> Vietnamese reply, Vietnamese command -> English reply
  const enToVi = parseCommand("place bridge deck 2", { replyLang: "vi" });
  assert.equal(enToVi?.actions[0].type, "place");
  assert.equal(enToVi?.actions[0].part, 1);
  assert.equal(enToVi?.reply, "Đặt mặt cầu 2 vào giữa sân.");

  const viToEn = parseCommand("phóng to đầu rồng", { replyLang: "en" });
  assert.equal(viToEn?.reply, "Scale up dragon head 25%.");

  // Back and forth + number words + scene actions
  const backAndForth = parseCommand("move dragon body back and forth", { replyLang: "en" });
  assert.equal(backAndForth?.actions[0].type, "move");
  assert.equal(backAndForth?.actions[0].part, 6);
  assert.equal(backAndForth?.actions[0].back, true);

  const wordNumRotate = parseCommand("rotate tail counter clockwise ninety degrees", { replyLang: "en" });
  assert.equal(wordNumRotate?.actions[0].type, "rotate");
  assert.equal(wordNumRotate?.actions[0].part, 7);
  assert.equal(wordNumRotate?.actions[0].direction, "ccw");
  assert.equal(wordNumRotate?.actions[0].amount, 90);

  assert.equal(parseCommand("reset size")?.actions[0].type, "reset_size");
  assert.equal(parseCommand("deselect")?.actions[0].type, "deselect");
  assert.equal(parseCommand("top view")?.actions[0].type, "top_view");
  assert.equal(parseCommand("frame all")?.actions[0].type, "frame");
  assert.equal(parseCommand("open parts tray")?.actions[0].type, "parts");
  assert.equal(parseCommand("select bridge pillar")?.actions[0].part, 4);

  const missingEn = parseCommand("place train", { replyLang: "en" });
  assert.equal(missingEn?.actions[0].type, "none");
  assert.equal(missingEn?.actions[0].missing, "train");
  assert.match(missingEn.reply, /has no "train"/);
});

test("voice-nlu fuzzy and phonetic recovery handles noisy EN/VI Whisper transcripts safely", () => {
  // English noisy STT
  assert.equal(parseCommand("place dragon hat")?.actions[0].part, 5);
  assert.equal(parseCommand("scale up dragon tale")?.actions[0].part, 7);
  assert.equal(parseCommand("select bridge piller")?.actions[0].part, 4);
  assert.equal(parseCommand("place desk 2")?.actions[0].part, 1); // digit parity keeps deck 2, not deck 1
  const zooming = parseCommand("zooming dragon head");
  assert.equal(zooming?.actions[0].type, "scale");
  assert.equal(zooming?.actions[0].direction, "up");
  assert.equal(zooming?.actions[0].part, 5);

  // Vietnamese noisy STT
  assert.equal(parseCommand("đặt đào rồng")?.actions[0].part, 5);
  assert.equal(parseCommand("chọn chú cầu")?.actions[0].part, 4);
  const phongTo = parseCommand("phòng to đầu rồng");
  assert.equal(phongTo?.actions[0].type, "scale");
  assert.equal(phongTo?.actions[0].direction, "up");
  assert.equal(phongTo?.actions[0].part, 5);
  assert.equal(parseCommand("đặt mắc cầu 2")?.actions[0].part, 1);
  const moveTail = parseCommand("di chuyển đuôi lòng sang trái");
  assert.equal(moveTail?.actions[0].type, "move");
  assert.equal(moveTail?.actions[0].part, 7);
  assert.equal(moveTail?.actions[0].direction, "left");

  // Negative cases must stay null
  assert.equal(parseCommand("hãy tự động sắp xếp bố cục thật cân đối"), null);
  assert.equal(parseCommand("hello how is the weather today"), null);
});
