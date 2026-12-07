/**
 * Canonical 8-Part catalog for KINEVERSE Dragon Bridge (Unity Part Tray, Voice NLU, Three.js fallback, API).
 * @typedef {Object} PartSpec
 * @property {number} index
 * @property {string} label
 * @property {string} name
 * @property {string} threePieceId
 * @property {string[]} aliases
 */

/** @type {readonly PartSpec[]} */
export const PARTS = Object.freeze([
  {
    index: 0,
    label: "Mat cau 1",
    name: "mặt cầu 1",
    threePieceId: "deck_1",
    aliases: ["mat cau 1", "mat cau mot", "mat cau so 1", "mat cau so mot", "nhip 1", "nhip mot"],
  },
  {
    index: 1,
    label: "Mat cau 2",
    name: "mặt cầu 2",
    threePieceId: "deck_2",
    aliases: ["mat cau 2", "mat cau hai", "mat cau so 2", "mat cau so hai", "nhip 2", "nhip hai"],
  },
  {
    index: 2,
    label: "Mat cau 3",
    name: "mặt cầu 3",
    threePieceId: "deck_1",
    aliases: ["mat cau 3", "mat cau ba", "mat cau so 3", "mat cau so ba", "nhip 3", "nhip ba"],
  },
  {
    index: 3,
    label: "Mat cau 4",
    name: "mặt cầu 4",
    threePieceId: "deck_2",
    aliases: ["mat cau 4", "mat cau bon", "mat cau tu", "mat cau so 4", "mat cau so bon", "nhip 4", "nhip bon"],
  },
  {
    index: 4,
    label: "Tru cau",
    name: "trụ cầu",
    threePieceId: "pillars",
    aliases: ["tru cau", "cot cau", "chan cau", "tru"],
  },
  {
    index: 5,
    label: "Dau rong",
    name: "đầu rồng",
    threePieceId: "dragon_head",
    aliases: ["dau rong", "dau con rong"],
  },
  {
    index: 6,
    label: "Than rong",
    name: "thân rồng",
    threePieceId: "dragon_body",
    aliases: ["than rong", "minh rong", "than con rong", "con rong"],
  },
  {
    index: 7,
    label: "Duoi rong",
    name: "đuôi rồng",
    threePieceId: "dragon_tail",
    aliases: ["duoi rong", "duoi con rong"],
  },
]);

export const GENERIC_PART_ALIASES = Object.freeze([{ alias: "mat cau", index: 0 }]);

export const NOT_IN_SCENE_PARTS = Object.freeze({
  "toa tau": "toa tàu",
  "dau tau": "đầu tàu",
  "doan tau": "đoàn tàu",
  "con tau": "con tàu",
  "tau hoa": "tàu hỏa",
  "xe lua": "xe lửa",
  "tau": "tàu",
});

/**
 * @param {number} index
 * @returns {PartSpec | undefined}
 */
export function partByIndex(index) {
  return PARTS.find((p) => p.index === index);
}

/**
 * @param {number | null | undefined} index
 * @returns {string}
 */
export function partName(index) {
  return partByIndex(index)?.name ?? "vật đang chọn";
}
