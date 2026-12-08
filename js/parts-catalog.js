/**
 * Canonical 8-Part catalog for SpaceMotion Dragon Bridge (Unity Part Tray, Voice NLU, Three.js fallback, API).
 * @typedef {Object} PartSpec
 * @property {number} index
 * @property {string} label
 * @property {string} name
 * @property {string} nameEn
 * @property {string} threePieceId
 * @property {string[]} aliases
 */

/** @type {readonly PartSpec[]} */
export const PARTS = Object.freeze([
  {
    index: 0,
    label: "Mat cau 1",
    name: "mặt cầu 1",
    nameEn: "bridge deck 1",
    threePieceId: "deck_1",
    aliases: [
      "mat cau 1", "mat cau mot", "mat cau so 1", "mat cau so mot", "nhip 1", "nhip mot",
      "bridge deck 1", "bridge deck one", "deck 1", "deck one", "span 1", "span one", "road 1", "first deck",
    ],
  },
  {
    index: 1,
    label: "Mat cau 2",
    name: "mặt cầu 2",
    nameEn: "bridge deck 2",
    threePieceId: "deck_2",
    aliases: [
      "mat cau 2", "mat cau hai", "mat cau so 2", "mat cau so hai", "nhip 2", "nhip hai",
      "bridge deck 2", "bridge deck two", "deck 2", "deck two", "span 2", "span two", "road 2", "second deck",
    ],
  },
  {
    index: 2,
    label: "Mat cau 3",
    name: "mặt cầu 3",
    nameEn: "bridge deck 3",
    threePieceId: "deck_1",
    aliases: [
      "mat cau 3", "mat cau ba", "mat cau so 3", "mat cau so ba", "nhip 3", "nhip ba",
      "bridge deck 3", "bridge deck three", "deck 3", "deck three", "span 3", "span three", "road 3", "third deck",
    ],
  },
  {
    index: 3,
    label: "Mat cau 4",
    name: "mặt cầu 4",
    nameEn: "bridge deck 4",
    threePieceId: "deck_2",
    aliases: [
      "mat cau 4", "mat cau bon", "mat cau tu", "mat cau so 4", "mat cau so bon", "nhip 4", "nhip bon",
      "bridge deck 4", "bridge deck four", "deck 4", "deck four", "span 4", "span four", "road 4", "fourth deck",
    ],
  },
  {
    index: 4,
    label: "Tru cau",
    name: "trụ cầu",
    nameEn: "bridge pillar",
    threePieceId: "pillars",
    aliases: [
      "tru cau", "cot cau", "chan cau", "tru",
      "bridge pillar", "bridge pier", "pillar", "pillars", "pier", "column", "support",
    ],
  },
  {
    index: 5,
    label: "Dau rong",
    name: "đầu rồng",
    nameEn: "dragon head",
    threePieceId: "dragon_head",
    aliases: [
      "dau rong", "dau con rong",
      "dragon head", "dragons head", "head of dragon", "head",
    ],
  },
  {
    index: 6,
    label: "Than rong",
    name: "thân rồng",
    nameEn: "dragon body",
    threePieceId: "dragon_body",
    aliases: [
      "than rong", "minh rong", "than con rong", "con rong",
      "dragon body", "dragons body", "body of dragon", "body", "dragon",
    ],
  },
  {
    index: 7,
    label: "Duoi rong",
    name: "đuôi rồng",
    nameEn: "dragon tail",
    threePieceId: "dragon_tail",
    aliases: [
      "duoi rong", "duoi con rong",
      "dragon tail", "dragons tail", "tail of dragon", "tail",
    ],
  },
]);

export const GENERIC_PART_ALIASES = Object.freeze([
  { alias: "mat cau", index: 0 },
  { alias: "bridge deck", index: 0 },
  { alias: "deck", index: 0 },
  { alias: "span", index: 0 },
]);

export const NOT_IN_SCENE_PARTS = Object.freeze({
  "toa tau": "toa tàu",
  "dau tau": "đầu tàu",
  "doan tau": "đoàn tàu",
  "con tau": "con tàu",
  "tau hoa": "tàu hỏa",
  "xe lua": "xe lửa",
  "tau": "tàu",
  "train car": "train car",
  "locomotive": "locomotive",
  "carriage": "carriage",
  "railcar": "railcar",
  "train": "train",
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
 * @param {"vi" | "en"} [lang]
 * @returns {string}
 */
export function partName(index, lang = "vi") {
  const part = partByIndex(index);
  if (lang === "en") return part?.nameEn ?? "selected part";
  return part?.name ?? "vật đang chọn";
}
