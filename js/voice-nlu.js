/**
 * Bilingual Voice Command NLU (Vietnamese + English, 100% browser-local).
 * Supports exact commands, multi-clause chaining with pronouns, Vietnamese phonetic folding,
 * and Damerau-Levenshtein fuzzy recovery for noisy Whisper/Web Speech transcripts.
 *
 * parseCommand("phóng to đầu rồng rồi xoay 360 độ") ->
 *   { actions: [{type:"scale",part:5,direction:"up",amount:25}, {type:"rotate",part:null,direction:"cw",amount:360}],
 *     reply: "Phóng to đầu rồng 25%, sau đó xoay 360°." }
 * parseCommand("scale up dragon head and then rotate 360 degrees", { replyLang: "en" }) ->
 *   { actions: [...], reply: "Scale up dragon head 25%, then rotate 360°." }
 */

import {
  PARTS,
  GENERIC_PART_ALIASES as GENERIC,
  NOT_IN_SCENE_PARTS as NOT_IN_SCENE,
  partName,
} from "./parts-catalog.js";

export { PARTS, partName };

const PRONOUNS = [
  "no", "cai nay", "cai do", "vat nay", "vat do", "vat dang chon", "chi tiet nay", "chi tiet do",
  "it", "this", "that", "this part", "that part", "this piece", "that piece", "selected", "selected part", "current", "current part",
];

const STOPWORDS_EN_VI = new Set([
  "help", "hold", "tell", "tall", "call", "ball", "both", "load", "read", "near", "here",
  "back", "high", "half", "part", "turn", "move", "drag", "good", "look", "keep", "what",
  "that", "this", "then", "with", "from", "into", "zoom", "spin", "left", "down", "size",
  "view", "all", "one", "two", "four", "five", "nine", "none", "place", "tray", "open",
  "chon", "xoay", "quay", "keo", "dat", "them", "nho", "lon", "trai", "phai", "tren", "duoi",
]);

export function normalize(text) {
  return (text || "").toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d").replace(/[^a-z0-9%\s]/g, " ")
    .replace(/\s+/g, " ").trim();
}

export function damerauLevenshtein(a, b) {
  const la = a.length;
  const lb = b.length;
  if (la === 0) return lb;
  if (lb === 0) return la;
  const dp = Array.from({ length: la + 1 }, () => new Array(lb + 1).fill(0));
  for (let i = 0; i <= la; i++) dp[i][0] = i;
  for (let j = 0; j <= lb; j++) dp[0][j] = j;
  for (let i = 1; i <= la; i++) {
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + cost);
      }
      dp[i][j] = val;
    }
  }
  return dp[la][lb];
}

export function viPhoneticKey(str) {
  return String(str || "")
    .replace(/(^| )tr/g, "$1ch")
    .replace(/(^| )gi/g, "$1d")
    .replace(/(^| )r/g, "$1d")
    .replace(/(^| )x/g, "$1s")
    .replace(/(^| )l/g, "$1n")
    .replace(/ao(?=( |$))/g, "au")
    .replace(/uoi(?=( |$))/g, "oi")
    .replace(/at(?=( |$))/g, "ac")
    .replace(/ut(?=( |$))/g, "uc")
    .replace(/ong(?=( |$))/g, "on");
}

const DIGIT_MAP = {
  "1": "1", mot: "1", one: "1", first: "1",
  "2": "2", hai: "2", two: "2", second: "2",
  "3": "3", ba: "3", three: "3", third: "3",
  "4": "4", bon: "4", tu: "4", four: "4", fourth: "4",
};

function extractDigitTag(str) {
  for (const tok of String(str || "").split(" ")) {
    if (tok in DIGIT_MAP) return DIGIT_MAP[tok];
  }
  return null;
}

const VI_NUM_WORDS = { mot: 1, hai: 2, ba: 3, bon: 4, tu: 4, nam: 5, lam: 5, sau: 6, bay: 7, tam: 8, chin: 9, muoi: 10 };
const EN_NUM_UNITS = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
const EN_NUM_TENS = {
  twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

function viWordsToNumber(s) {
  const toks = s.split(" ");
  let total = 0, cur = 0, seen = false;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t === "tram") { cur = (cur || 1) * 100; total += cur; cur = 0; seen = true; }
    else if (t === "muoi" && cur) { cur *= 10; seen = true; }
    else if (t in VI_NUM_WORDS) {
      if (t === "muoi") cur += 10; else cur += VI_NUM_WORDS[t];
      seen = true;
    } else if (seen) break;
  }
  return seen ? total + cur : null;
}

function enWordsToNumber(s) {
  const toks = s.split(" ").filter((t) => t !== "and");
  if (toks.length === 2 && toks[0] in EN_NUM_UNITS && EN_NUM_UNITS[toks[0]] >= 1 && EN_NUM_UNITS[toks[0]] <= 9 && toks[1] in EN_NUM_TENS) {
    // Spoken degree shorthand: "three sixty" -> 360, "one eighty" -> 180
    return EN_NUM_UNITS[toks[0]] * 100 + EN_NUM_TENS[toks[1]];
  }
  let total = 0, cur = 0, seen = false;
  for (const t of toks) {
    if (t === "hundred") {
      cur = (cur || 1) * 100;
      total += cur;
      cur = 0;
      seen = true;
    } else if (t === "thousand") {
      cur = (cur || 1) * 1000;
      total += cur;
      cur = 0;
      seen = true;
    } else if (t in EN_NUM_TENS) {
      cur += EN_NUM_TENS[t];
      seen = true;
    } else if (t in EN_NUM_UNITS) {
      cur += EN_NUM_UNITS[t];
      seen = true;
    } else if (seen) {
      break;
    }
  }
  return seen ? total + cur : null;
}

function numberIn(s) {
  const d = s.match(/(\d+(?:[.,]\d+)?)/);
  if (d) return parseFloat(d[1].replace(",", "."));
  const enWord = "(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fourty|fifty|sixty|seventy|eighty|ninety|hundred|thousand)";
  const enRegex = new RegExp(`\\b(${enWord}(?: (?:and )?${enWord})*)\\b`);
  const enMatch = s.match(enRegex);
  if (enMatch) {
    const val = enWordsToNumber(enMatch[1]);
    if (val != null) return val;
  }
  const viWord = "(?:mot|hai|ba|bon|tu|nam|lam|sau|bay|tam|chin|muoi|tram)";
  const viRegex = new RegExp(`\\b(${viWord}(?: ${viWord})*)\\b`);
  const viMatch = s.match(viRegex);
  return viMatch ? viWordsToNumber(viMatch[1]) : null;
}

const escapeRe = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function findMissing(s) {
  const keys = Object.keys(NOT_IN_SCENE).sort((a, b) => b.length - a.length);
  for (const a of keys) {
    if (new RegExp(`(^| )${escapeRe(a)}( |$)`).test(s)) return NOT_IN_SCENE[a];
  }
  return null;
}

function findPartExact(s) {
  // Longest alias first so "duoi rong" wins over "rong", "mat cau 2" over "mat cau".
  const all = [];
  for (const p of PARTS) for (const a of p.aliases) all.push({ a, index: p.index, generic: false });
  for (const g of GENERIC) all.push({ a: g.alias, index: g.index, generic: true });
  all.sort((x, y) => y.a.length - x.a.length);
  for (const { a, index } of all) {
    const re = new RegExp(`(^| )${escapeRe(a)}( |$)`);
    if (re.test(s)) return { index, alias: a, matchedSpan: a };
  }
  return null;
}

function findPartFuzzy(s, { multiWordOnly = false } = {}) {
  const tokens = s.split(" ").filter(Boolean);
  if (!tokens.length) return null;

  const all = [];
  for (const p of PARTS) for (const a of p.aliases) all.push({ a, index: p.index, generic: false });
  for (const g of GENERIC) all.push({ a: g.alias, index: g.index, generic: true });

  let best = null;
  for (const { a, index, generic } of all) {
    if (a.length < 4) continue;
    const aTokens = a.split(" ");
    const winLen = aTokens.length;
    if (multiWordOnly && winLen < 2) continue;
    if (tokens.length < winLen) continue;

    const aliasDigit = extractDigitTag(a);
    const aliasPhon = viPhoneticKey(a);

    for (let i = 0; i <= tokens.length - winLen; i++) {
      const span = tokens.slice(i, i + winLen).join(" ");
      if (winLen === 1 && STOPWORDS_EN_VI.has(span)) continue;

      const winDigit = extractDigitTag(span);
      if (aliasDigit !== null && winDigit !== aliasDigit) continue;
      if (aliasDigit === null && winDigit !== null) continue;

      let score = 0;
      const dist = damerauLevenshtein(span, a);
      const maxLen = Math.max(span.length, a.length);
      const sim = 1 - dist / maxLen;

      if (a.length >= 6 && viPhoneticKey(span) === aliasPhon) {
        score = 0.96;
      } else if (winLen >= 2 || a.length >= 6) {
        const phonDist = damerauLevenshtein(viPhoneticKey(span), aliasPhon);
        const phonSim = 1 - phonDist / Math.max(viPhoneticKey(span).length, aliasPhon.length);
        if ((dist <= 2 && sim >= 0.72) || (a.length >= 6 && phonDist <= 1 && phonSim >= 0.8)) {
          score = Math.max(sim, phonSim - 0.03);
        }
      } else if (dist === 1 && span.length >= 4 && a.length >= 4) {
        score = 0.75;
      }

      if (score > 0) {
        // Rank multi-word specific matches cleanly above single-word umbrellas.
        const rank = score + (generic ? 0 : 0.08) + winLen * 0.2 + (aliasDigit ? 0.05 : 0);
        if (!best || rank > best.rank) {
          best = { index, alias: a, matchedSpan: span, rank };
        }
      }
    }
  }
  return best ? { index: best.index, alias: best.alias, matchedSpan: best.matchedSpan } : null;
}

function findPart(s, { exactOnly = false } = {}) {
  const exact = findPartExact(s);
  if (exact) {
    // If only an umbrella word ("dragon" / "con rong") matched, prefer a 2+ word fuzzy part ("dragon hat" -> head, "dragon tale" -> tail).
    if (!exactOnly && (exact.alias === "dragon" || exact.alias === "con rong")) {
      const fuzzy = findPartFuzzy(s, { multiWordOnly: true });
      if (fuzzy) return fuzzy;
    }
    return exact;
  }
  if (exactOnly || findMissing(s)) return null;
  return findPartFuzzy(s);
}

const has = (s, list) => list.some((w) => new RegExp(`(^| )${escapeRe(w)}( |$)`).test(s));

function hasFuzzyToken(s, targets) {
  const tokens = s.split(" ").filter(Boolean);
  for (const tok of tokens) {
    if (tok.length < 5 || STOPWORDS_EN_VI.has(tok)) continue;
    for (const target of targets) {
      if (target.length < 6) continue;
      if (damerauLevenshtein(tok, target) <= 1) return true;
    }
  }
  return false;
}

// Each clause is one command. Protect multi-word "back and forth" / "qua roi lai" before splitting.
function splitClauses(s) {
  const guarded = s
    .replace(/\bback and forth\b/g, "backandforth")
    .replace(/\bqua roi lai\b/g, "quarolai");
  return guarded
    .split(/ (?:roi|sau do|tiep theo|tiep do|xong|va sau do|va|and then|then|after that|and|,) /)
    .map((x) => x.trim())
    .filter(Boolean);
}

function parseClause(raw, ctx) {
  const exactOnly = Boolean(ctx?.exactOnly);
  const fuzzyToken = exactOnly ? () => false : hasFuzzyToken;
  const missingExact = findMissing(raw);
  const found = findPart(raw, { exactOnly });
  const missing = found ? null : missingExact;
  // Remove the matched part name before reading directions ("duoi rong" contains "duoi" = down).
  const stripTarget = found ? (found.matchedSpan || found.alias) : null;
  const s = stripTarget
    ? raw.replace(new RegExp(`(^| )${escapeRe(stripTarget)}( |$)`), " ").replace(/\s+/g, " ").trim()
    : raw;
  const part = found ? found.index : (has(s, PRONOUNS) ? null : undefined);
  const base = { part: part ?? null, missing };

  if (has(s, [
    "kich thuoc ban dau", "kich thuoc goc", "co ban dau", "co goc", "tra ve kich thuoc", "ve kich thuoc ban dau", "kich thuoc mac dinh",
    "reset size", "original size", "default size", "normal size", "reset scale", "restore size", "initial size",
  ])) {
    return { ...base, type: "reset_size" };
  }

  const down = has(s, [
    "thu nho", "nho lai", "nho di", "nho hon", "nho xuong", "giam kich thuoc", "zoom out", "zooming out",
    "lam nho", "thu lai", "tu nho",
    "scale down", "shrink", "make smaller", "make it smaller", "smaller", "decrease size", "reduce size", "size down", "minimize",
  ]) || fuzzyToken(s, ["smaller", "shrink", "minimize"]);

  const up = !down && (
    has(s, [
      "phong to", "phong lon", "phòng to", "bong to", "pong to", "to len", "to ra", "lon len", "lon hon", "to hon",
      "tang kich thuoc", "zoom in", "zooming in", "zooming", "zoomed in", "phong dai", "keo to", "lam to", "lam lon",
      "scale up", "scale ap", "enlarge", "make bigger", "make it bigger", "make larger", "make it larger",
      "bigger", "larger", "grow", "increase size", "expand", "scale larger", "size up",
    ]) || fuzzyToken(s, ["enlarge", "bigger", "larger"])
  );

  if (up || down) {
    let amount = 25;
    const n = numberIn(s);
    if (has(s, ["gap doi", "gap hai", "gap 2", "x2", "double", "twice", "two times"])) amount = 100;
    else if (has(s, ["gap ba", "gap 3", "x3", "triple", "three times"])) amount = 200;
    else if (has(s, ["mot chut", "mot ti", "mot it", "chut xiu", "ti xiu", "nhe", "a little", "a bit", "slightly", "tiny bit"])) amount = 10;
    else if (has(s, ["mot nua", "nua", "half"]) && down) amount = 50;
    else if (n != null && /%|phan tram|percent/.test(s)) amount = n;
    else if (n != null && n <= 10) amount = n * 10;
    else if (n != null) amount = n;
    return { ...base, type: "scale", direction: up ? "up" : "down", amount: Math.max(5, Math.min(300, amount)) };
  }

  const isRotate = has(s, [
    "xoay", "quay", "lat", "vong quanh", "xoay tron", "quay tron",
    "rotate", "turn", "spin", "twist", "revolve",
  ]) || fuzzyToken(s, ["rotate"]) || (has(s, ["xay"]) && (numberIn(s) != null || has(s, ["trai", "phai", "vong", "do", "chieu"])));

  if (isRotate) {
    let amount = 90;
    const sFixed = s.replace(/\b(1|mot|one|a) (vong|turn|circle)\b/, " 360 ");
    const n = numberIn(sFixed);
    if (has(s, ["mot vong", "1 vong", "tron vong", "ca vong", "quay tron", "xoay tron", "full circle", "full turn", "one turn", "whole circle"])) amount = 360;
    else if (has(s, ["nua vong", "half turn", "half circle"])) amount = 180;
    else if (has(s, ["quarter turn"])) amount = 90;
    else if (n != null) amount = /(vong|turns?)/.test(s) ? n * 360 : n;
    const ccw = has(s, [
      "trai", "nguoc", "nguoc chieu", "sang trai", "ve trai", "nguoc kim dong ho",
      "left", "counterclockwise", "counter clockwise", "anti clockwise", "anticlockwise", "ccw",
    ]) || fuzzyToken(s, ["counterclockwise", "anticlockwise"]);
    return { ...base, type: "rotate", direction: ccw ? "ccw" : "cw", amount: Math.max(15, Math.min(1440, amount)) };
  }

  const moveVerb = has(s, [
    "di chuyen", "dich", "dich chuyen", "keo", "dua", "chay", "di", "tien", "lui", "chuyen", "day",
    "move", "shift", "slide", "push", "pull", "bring", "drag", "translate", "go",
  ]) || fuzzyToken(s, ["translate"]);
  const dirWord = has(s, [
    "trai", "phai", "len", "xuong", "tren", "duoi", "truoc", "sau", "tien", "lui", "gan", "xa",
    "left", "right", "up", "down", "higher", "lower", "raise", "lift", "closer", "nearer", "farther", "further", "away", "towards", "forward", "backandforth",
  ]);
  if (moveVerb && !has(s, ["dat vao san", "dua ra san", "dua vao san", "them vao", "lay ra", "put it in", "put in", "bring out"])) {
    let direction = "right";
    if (has(s, ["lai gan", "gan hon", "gan lai", "toi gan", "closer", "nearer", "come closer", "bring closer", "towards"])) direction = "near";
    else if (has(s, ["ra xa", "xa hon", "lui xa", "di xa", "farther", "further", "away", "move away", "push back"])) direction = "far";
    else if (has(s, ["trai", "lui", "ve sau", "left"])) direction = "left";
    else if (has(s, ["phai", "tien", "ve truoc", "right", "forward"])) direction = "right";
    else if (has(s, ["len", "len tren", "tren", "up", "higher", "raise", "lift"])) direction = "up";
    else if (has(s, ["xuong", "xuong duoi", "duoi", "down", "lower", "drop down"])) direction = "down";
    let amount = 12; // % chiều rộng khung Unity
    if (has(s, ["mot chut", "mot ti", "mot it", "chut xiu", "ti xiu", "nhe", "a little", "a bit", "slightly"])) amount = 5;
    else if (has(s, ["nhieu", "that xa", "het co", "that nhieu", "a lot", "far", "much"])) amount = 25;
    const back = has(s, ["qua lai", "di lai", "di ve", "chay qua chay lai", "quarolai", "backandforth"]);
    return { ...base, type: "move", direction, amount, back, defaulted: !dirWord };
  }

  if (has(s, ["dat", "them", "lay", "dua ra", "dua vao", "cho vao", "bo vao", "dat vao", "lap", "place", "add", "put", "spawn", "insert", "create", "bring out", "drop"]) && found)
    return { ...base, type: "place" };
  if (has(s, ["bo chon", "huy chon", "khong chon", "deselect", "unselect", "clear selection", "cancel selection", "select none", "drop selection"]) || fuzzyToken(s, ["deselect", "unselect"]))
    return { ...base, type: "deselect" };
  if (has(s, ["chon", "lay", "cam", "select", "pick", "choose", "grab", "focus"]) && found)
    return { ...base, type: "select" };
  if (has(s, [
    "nhin tu tren", "goc nhin tren", "top view", "nhin tren xuong", "che do nhin tren", "ban do",
    "bird view", "birds eye", "bird eye", "overhead", "overhead view", "look from above", "view from above", "from above", "map view",
  ])) return { ...base, type: "top_view" };
  if (has(s, [
    "can khung", "nhin toan bo", "nhin toan canh", "toan canh", "can giua", "thu khung",
    "frame", "frame all", "fit view", "fit all", "fit screen", "center view", "overview", "reset view", "reset camera", "show all", "zoom to fit",
  ])) return { ...base, type: "frame" };
  if (has(s, [
    "mo khay", "dong khay", "khay", "danh sach chi tiet", "parts",
    "open parts", "close parts", "toggle parts", "parts tray", "part tray", "open tray", "close tray", "toggle tray", "show parts", "hide parts", "parts list",
  ])) return { ...base, type: "parts" };
  if (missing) return { ...base, type: "none" };
  return null;
}

export function parseCommand(text, ctx = {}) {
  const s = normalize(text);
  if (!s) return null;
  const replyLang = ctx.replyLang === "en" ? "en" : "vi";
  const actions = [];
  let lastPart = null;
  for (const clause of splitClauses(s)) {
    let a = parseClause(clause, ctx);
    if (!a) continue;
    // Named something that is not in the scene: do nothing, say so.
    if (a.missing && a.part == null) a = { type: "none", part: null, missing: a.missing, wanted: a.type };
    // "phóng to đầu rồng rồi xoay nó" -> later clauses reuse the part named before.
    if (a.part == null && lastPart != null && !a.missing) a.part = lastPart;
    if (a.part != null) lastPart = a.part;
    actions.push(a);
  }
  if (!actions.length) return null;
  return { actions, reply: describe(actions, replyLang) };
}

const DIR_VI = {
  left: "sang trái", right: "sang phải", up: "lên trên", down: "xuống dưới",
  near: "lại gần", far: "ra xa", cw: "theo chiều kim đồng hồ", ccw: "ngược chiều kim đồng hồ",
};

const DIR_EN = {
  left: "left", right: "right", up: "up", down: "down",
  near: "closer", far: "farther", cw: "clockwise", ccw: "counterclockwise",
};

export function describeOne(a, lang = "vi") {
  if (lang === "en") {
    const who = partName(a.part, "en");
    switch (a.type) {
      case "scale": return `${a.direction === "up" ? "Scale up" : "Scale down"} ${who} ${Math.round(a.amount)}%`;
      case "reset_size": return `Reset ${who} to original size`;
      case "rotate": return `Rotate ${who} ${Math.round(a.amount)}° ${DIR_EN[a.direction] || ""}`.trim();
      case "move": return `Move ${who} ${DIR_EN[a.direction] || ""}${a.back ? " back and forth" : ""}`.trim();
      case "place": return `Place ${who} in scene`;
      case "select": return `Select ${who}`;
      case "deselect": return "Deselect";
      case "top_view": return "Toggle top view";
      case "frame": return "Frame all objects";
      case "parts": return "Toggle parts tray";
      case "none": return a.missing
        ? `Current scene (Dragon Bridge) has no "${a.missing}". Available parts: ${PARTS.map((p) => p.nameEn).join(", ")}`
        : "No action";
      default: return a.type;
    }
  }

  const who = a.part != null ? partName(a.part, "vi") : "vật đang chọn";
  switch (a.type) {
    case "scale": return `${a.direction === "up" ? "Phóng to" : "Thu nhỏ"} ${who} ${Math.round(a.amount)}%`;
    case "reset_size": return `Đưa ${who} về kích thước ban đầu`;
    case "rotate": return `Xoay ${who} ${Math.round(a.amount)}° ${DIR_VI[a.direction] || ""}`.trim();
    case "move": return `Di chuyển ${who} ${DIR_VI[a.direction] || ""}${a.back ? " rồi quay lại" : ""}`;
    case "place": return `Đặt ${who} vào giữa sân`;
    case "select": return `Chọn ${who}`;
    case "deselect": return "Bỏ chọn";
    case "top_view": return "Bật/tắt góc nhìn từ trên";
    case "frame": return "Căn lại khung nhìn";
    case "parts": return "Mở/đóng khay Parts";
    case "none": return a.missing
      ? `Cảnh hiện tại (Cầu Rồng) không có "${a.missing}". Các chi tiết có: ${PARTS.map((p) => p.name).join(", ")}`
      : "Không có thao tác";
    default: return a.type;
  }
}

export function describe(actions, lang = "vi") {
  const parts = actions.map((a) => describeOne(a, lang));
  if (lang === "en") {
    return parts.length === 1
      ? parts[0] + "."
      : parts.slice(0, -1).join(", ") + ", then " + parts.at(-1).charAt(0).toLowerCase() + parts.at(-1).slice(1) + ".";
  }
  return parts.length === 1
    ? parts[0] + "."
    : parts.slice(0, -1).join(", ") + ", sau đó " + parts.at(-1).charAt(0).toLowerCase() + parts.at(-1).slice(1) + ".";
}

const DOMAIN_TOKENS = (() => {
  const set = new Set([
    ...PRONOUNS.flatMap((p) => p.split(" ")),
    "phong", "to", "lon", "thu", "nho", "lai", "di", "len", "ra", "hon", "xuong", "giam", "tang",
    "kich", "thuoc", "ban", "dau", "goc", "co", "tra", "ve", "mac", "dinh", "gap", "doi", "hai", "ba",
    "chut", "ti", "xiu", "nhe", "nua", "phan", "tram", "percent", "scale", "up", "down", "zoom", "in",
    "out", "shrink", "make", "it", "bigger", "smaller", "larger", "decrease", "reduce", "size",
    "minimize", "enlarge", "grow", "increase", "expand", "reset", "original", "default", "normal",
    "restore", "initial", "double", "twice", "triple", "times", "little", "bit", "slightly", "tiny",
    "half", "xoay", "quay", "lat", "vong", "quanh", "tron", "chieu", "kim", "dong", "ho", "nguoc",
    "sang", "trai", "phai", "do", "rotate", "turn", "spin", "twist", "revolve", "cw", "ccw",
    "clockwise", "counterclockwise", "counter", "anti", "anticlockwise", "left", "right", "degree",
    "degrees", "full", "circle", "whole", "quarter", "chuyen", "dich", "keo", "dua", "chay", "tien",
    "lui", "day", "truoc", "sau", "gan", "xa", "toi", "qua", "nhieu", "het", "move", "shift", "slide",
    "push", "pull", "bring", "drag", "translate", "go", "higher", "lower", "raise", "lift", "closer",
    "nearer", "farther", "further", "away", "towards", "forward", "back", "and", "forth", "much", "a",
    "lot", "dat", "them", "lay", "cho", "bo", "vao", "san", "giua", "lap", "cam", "huy", "khong",
    "place", "add", "put", "spawn", "insert", "create", "drop", "select", "pick", "choose", "grab",
    "focus", "deselect", "unselect", "clear", "selection", "cancel", "none", "nhin", "tu", "tren",
    "goc", "che", "can", "khung", "mo", "khay", "danh", "sach", "parts", "top", "view", "bird",
    "birds", "eye", "overhead", "look", "from", "above", "map", "frame", "all", "fit", "screen",
    "center", "overview", "camera", "show", "open", "close", "toggle", "tray", "list", "hide",
    "then", "after", "or", "roi", "va", "tiep", "theo", "xong", "hay", "lam", "on", "please", "the",
    "by", "with", "into", "chiec", "thanh", "vien", "cua", "toan", "canh",
    ...Object.keys(VI_NUM_WORDS), ...Object.keys(EN_NUM_UNITS), ...Object.keys(EN_NUM_TENS),
    "tram", "muoi", "lam", "hundred", "thousand",
  ]);
  for (const p of PARTS) {
    for (const a of p.aliases) {
      for (const t of normalize(a).split(" ")) if (t) set.add(t);
    }
  }
  for (const g of GENERIC) {
    for (const t of normalize(g.alias).split(" ")) if (t) set.add(t);
  }
  return set;
})();

/**
 * Returns true if `heardText` is likely a self-echo of recently spoken TTS `spokenText` (token overlap > 0.6).
 * @param {string} heardText
 * @param {string} spokenText
 * @returns {boolean}
 */
export function isTextEcho(heardText, spokenText) {
  const hNorm = normalize(heardText);
  const sNorm = normalize(spokenText);
  if (!hNorm || !sNorm) return false;
  if (hNorm === sNorm) return true;
  const hTokens = hNorm.split(" ").filter(Boolean);
  const sTokens = sNorm.split(" ").filter(Boolean);
  if (!hTokens.length || !sTokens.length) return false;
  const sSet = new Set(sTokens);
  let inter = 0;
  const seen = new Set();
  for (const tok of hTokens) {
    if (!seen.has(tok) && sSet.has(tok)) {
      inter += 1;
      seen.add(tok);
    }
  }
  if (hTokens.length >= 2 && inter / hTokens.length > 0.6 && inter / sTokens.length >= 0.5) {
    return true;
  }
  return inter / Math.max(hTokens.length, sTokens.length) > 0.6;
}

function extractNumbersKey(text) {
  const norm = normalize(text);
  if (!norm) return "";
  const nums = norm.match(/\d+(?:\.\d+)?/g) || [];
  const wordNum = numberIn(norm);
  if (!nums.length && wordNum != null) return String(wordNum);
  return nums.join(",");
}

/**
 * Selects the best N-best alternative using strict rank penalty & exact-parse rescue.
 * Hypothesis rank > 0 is accepted ONLY if rank 0 lacks an exact parse, alt k parses with exactOnly=true,
 * and alt k does not contradict numeric values in rank 0.
 * @param {Array<{ transcript?: string, confidence?: number } | string>} alternatives
 * @param {{ replyLang?: "en" | "vi", continuous?: boolean }} [opts]
 */
export function selectBestAlternative(alternatives, { replyLang = "vi", continuous = false } = {}) {
  const cap = continuous ? 2 : 3;
  const rawList = Array.isArray(alternatives) ? alternatives : [];
  const cleaned = [];
  for (let i = 0; i < Math.min(rawList.length, cap); i++) {
    const item = rawList[i];
    const transcript = String(typeof item === "string" ? item : item?.transcript || "")
      .replace(/\s+/g, " ")
      .trim();
    if (transcript) cleaned.push({ transcript, rank: i });
  }
  if (!cleaned.length) {
    return { transcript: "", plan: null, rank: 0, exact: false, score: -Infinity };
  }

  const first = cleaned[0];
  const exact0 = parseCommand(first.transcript, { replyLang, exactOnly: true });
  if (exact0) {
    return { transcript: first.transcript, plan: exact0, rank: 0, exact: true, score: 1.0 };
  }

  const firstNums = extractNumbersKey(first.transcript);
  const firstHasDigits = /\d/.test(first.transcript);
  for (let i = 1; i < cleaned.length; i++) {
    const alt = cleaned[i];
    const altNums = extractNumbersKey(alt.transcript);
    if ((firstNums && altNums && altNums !== firstNums) || (firstHasDigits && altNums !== firstNums)) {
      continue;
    }
    const altPlan = parseCommand(alt.transcript, { replyLang, exactOnly: true });
    if (altPlan) {
      return {
        transcript: alt.transcript,
        plan: altPlan,
        rank: alt.rank,
        exact: true,
        score: Number((1.0 - 0.15 * alt.rank).toFixed(2)),
      };
    }
  }

  const fuzzy0 = parseCommand(first.transcript, { replyLang, exactOnly: false });
  return {
    transcript: first.transcript,
    plan: fuzzy0,
    rank: 0,
    exact: false,
    score: fuzzy0 ? 0.8 : 0,
  };
}

/**
 * Evaluates whether a parsed transcript in Always Listen mode passes utterance length,
 * action validity, and domain-token coverage gates before executing on the scene.
 * @param {string} text
 * @param {{ actions?: any[] } | null} plan
 * @param {{ inAttentionWindow?: boolean }} [opts]
 */
export function evaluateAlwaysListenGate(text, plan, { inAttentionWindow = false } = {}) {
  const norm = normalize(text);
  const tokens = norm ? norm.split(" ").filter(Boolean) : [];
  if (!tokens.length || tokens.length > 12) {
    return { ok: false, reason: "too_long", wordCount: tokens.length, coverage: 0 };
  }
  const realActions = (plan?.actions || []).filter((a) => a && a.type !== "none");
  if (!realActions.length) {
    return { ok: false, reason: "no_action", wordCount: tokens.length, coverage: 0 };
  }
  let matched = 0;
  for (const tok of tokens) {
    if (DOMAIN_TOKENS.has(tok) || /^\d+%?$/.test(tok)) matched += 1;
  }
  const coverage = matched / tokens.length;
  const minCoverage = inAttentionWindow ? 0.55 : 0.78;
  if (tokens.length >= 5 && coverage < minCoverage) {
    return { ok: false, reason: "low_coverage", wordCount: tokens.length, coverage };
  }
  if (
    !inAttentionWindow &&
    realActions.length === 1 &&
    realActions[0].type === "move" &&
    realActions[0].defaulted &&
    realActions[0].part == null &&
    coverage < 0.85
  ) {
    return { ok: false, reason: "weak_move_chatter", wordCount: tokens.length, coverage };
  }
  return { ok: true, wordCount: tokens.length, coverage };
}
