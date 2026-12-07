/**
 * Bộ hiểu lệnh giọng nói tiếng Việt (chạy trong trình duyệt, không cần mạng).
 * parseCommand("phóng to đầu rồng rồi xoay 360 độ") ->
 *   { actions: [{type:"scale",part:5,direction:"up",amount:25}, {type:"rotate",part:null,direction:"cw",amount:360}],
 *     reply: "Phóng to đầu rồng 25%, sau đó xoay 360°." }
 * Trả về null nếu không nhận ra lệnh nào (khi đó có thể nhờ AI ở /api/voice).
 */

// Chi tiết có trong cảnh. index = thứ tự trong khay Parts của Unity (PlaceAtCentre(index)).
// Muốn thêm mô hình mới (vd. đoàn tàu), thêm tên và các cách gọi vào đây.
export const PARTS = [
  { index: 0, name: "mặt cầu 1", aliases: ["mat cau 1", "mat cau mot", "mat cau so 1", "mat cau so mot", "nhip 1", "nhip mot"] },
  { index: 1, name: "mặt cầu 2", aliases: ["mat cau 2", "mat cau hai", "mat cau so 2", "mat cau so hai", "nhip 2", "nhip hai"] },
  { index: 2, name: "mặt cầu 3", aliases: ["mat cau 3", "mat cau ba", "mat cau so 3", "mat cau so ba", "nhip 3", "nhip ba"] },
  { index: 3, name: "mặt cầu 4", aliases: ["mat cau 4", "mat cau bon", "mat cau tu", "mat cau so 4", "mat cau so bon", "nhip 4", "nhip bon"] },
  { index: 4, name: "trụ cầu", aliases: ["tru cau", "cot cau", "chan cau", "tru"] },
  { index: 5, name: "đầu rồng", aliases: ["dau rong", "dau con rong"] },
  { index: 6, name: "thân rồng", aliases: ["than rong", "minh rong", "than con rong", "con rong"] },
  { index: 7, name: "đuôi rồng", aliases: ["duoi rong", "duoi con rong"] },
];
// "mặt cầu" không kèm số -> mặt cầu 1.
const GENERIC = [{ alias: "mat cau", index: 0 }];
// Vật được nhắc tới nhưng không có trong cảnh hiện tại.
const NOT_IN_SCENE = { "toa tau": "toa tàu", "dau tau": "đầu tàu", "doan tau": "đoàn tàu", "con tau": "con tàu", "tau hoa": "tàu hỏa", "xe lua": "xe lửa", "tau": "tàu" };
const PRONOUNS = ["no", "cai nay", "cai do", "vat nay", "vat do", "vat dang chon", "chi tiet nay", "chi tiet do"];

export function normalize(text) {
  return (text || "").toLowerCase()
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/đ/g, "d").replace(/[^a-z0-9%\s]/g, " ")
    .replace(/\s+/g, " ").trim();
}

const NUM_WORDS = { mot: 1, hai: 2, ba: 3, bon: 4, tu: 4, nam: 5, lam: 5, sau: 6, bay: 7, tam: 8, chin: 9, muoi: 10 };
function wordsToNumber(s) {
  // "ba tram sau muoi" -> 360, "chin muoi" -> 90, "bon lam" -> 45
  const toks = s.split(" ");
  let total = 0, cur = 0, seen = false;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t === "tram") { cur = (cur || 1) * 100; total += cur; cur = 0; seen = true; }
    else if (t === "muoi" && cur) { cur *= 10; seen = true; }
    else if (t in NUM_WORDS) {
      if (t === "muoi") cur += 10; else cur += NUM_WORDS[t];
      seen = true;
    } else if (seen) break;
  }
  return seen ? total + cur : null;
}
function numberIn(s) {
  const d = s.match(/(\d+(?:[.,]\d+)?)/);
  if (d) return parseFloat(d[1].replace(",", "."));
  const m = s.match(/((?:mot|hai|ba|bon|tu|nam|lam|sau|bay|tam|chin|muoi|tram)(?: (?:mot|hai|ba|bon|tu|nam|lam|sau|bay|tam|chin|muoi|tram))*)/);
  return m ? wordsToNumber(m[1]) : null;
}

function findPart(s) {
  // Longest alias first so "duoi rong" wins over "rong", "mat cau 2" over "mat cau".
  const all = [];
  for (const p of PARTS) for (const a of p.aliases) all.push({ a, index: p.index });
  for (const g of GENERIC) all.push({ a: g.alias, index: g.index });
  all.sort((x, y) => y.a.length - x.a.length);
  for (const { a, index } of all) {
    const re = new RegExp(`(^| )${a}( |$)`);
    if (re.test(s)) return { index, alias: a };
  }
  return null;
}
function findMissing(s) {
  for (const a of Object.keys(NOT_IN_SCENE)) if (new RegExp(`(^| )${a}( |$)`).test(s)) return NOT_IN_SCENE[a];
  return null;
}
const has = (s, list) => list.some(w => new RegExp(`(^| )${w}( |$)`).test(s));

// Each clause is one command. Split "phóng to đầu rồng rồi xoay 360 độ".
function splitClauses(s) {
  return s.split(/ (?:roi|sau do|tiep theo|tiep do|xong|va sau do|va|,) /).map(x => x.trim()).filter(Boolean);
}

function parseClause(raw, ctx) {
  const found = findPart(raw);
  const missing = found ? null : findMissing(raw);
  // Remove the part name before reading directions ("duoi rong" contains "duoi" = down).
  const s = found ? raw.replace(new RegExp(`(^| )${found.alias}( |$)`), " ").replace(/\s+/g, " ").trim() : raw;
  const part = found ? found.index : (has(s, PRONOUNS) ? null : undefined);
  const base = { part: part ?? null, missing };

  if (has(s, ["kich thuoc ban dau", "kich thuoc goc", "co ban dau", "co goc", "tra ve kich thuoc", "ve kich thuoc ban dau", "kich thuoc mac dinh"]))
    return { ...base, type: "reset_size" };

  const up = has(s, ["phong to", "phong lon", "to len", "to ra", "lon len", "lon hon", "to hon", "tang kich thuoc", "zoom in", "phong dai", "keo to", "lam to", "lam lon"]);
  const down = has(s, ["thu nho", "nho lai", "nho di", "nho hon", "nho xuong", "giam kich thuoc", "zoom out", "lam nho", "thu lai"]);
  if (up || down) {
    let amount = 25;
    const n = numberIn(s);
    if (has(s, ["gap doi", "gap hai", "gap 2", "x2"])) amount = 100;
    else if (has(s, ["gap ba", "gap 3", "x3"])) amount = 200;
    else if (has(s, ["mot chut", "mot ti", "mot it", "chut xiu", "ti xiu", "nhe"])) amount = 10;
    else if (has(s, ["mot nua", "nua"]) && down) amount = 50;
    else if (n != null && /%|phan tram/.test(s)) amount = n;
    else if (n != null && n <= 10) amount = n * 10;
    else if (n != null) amount = n;
    return { ...base, type: "scale", direction: up ? "up" : "down", amount: Math.max(5, Math.min(300, amount)) };
  }

  if (has(s, ["xoay", "quay", "lat", "vong quanh", "xoay tron", "quay tron", "rotate"])) {
    let amount = 90;
    const n = numberIn(s.replace(/\b(1|mot) vong\b/, " 360 "));
    if (has(s, ["mot vong", "1 vong", "tron vong", "ca vong", "quay tron", "xoay tron"])) amount = 360;
    else if (has(s, ["nua vong"])) amount = 180;
    else if (n != null) amount = /vong/.test(s) ? n * 360 : n;
    const ccw = has(s, ["trai", "nguoc", "nguoc chieu", "sang trai", "ve trai", "nguoc kim dong ho"]);
    return { ...base, type: "rotate", direction: ccw ? "ccw" : "cw", amount: Math.max(15, Math.min(1440, amount)) };
  }

  const moveVerb = has(s, ["di chuyen", "dich", "dich chuyen", "keo", "dua", "chay", "di", "tien", "lui", "chuyen", "move", "day"]);
  const dirWord = has(s, ["trai", "phai", "len", "xuong", "tren", "duoi", "truoc", "sau", "tien", "lui", "gan", "xa"]);
  if (moveVerb && !has(s, ["dat vao san", "dua ra san", "dua vao san", "them vao", "lay ra"])) {
    let direction = "right";
    if (has(s, ["lai gan", "gan hon", "gan lai", "toi gan"])) direction = "near";
    else if (has(s, ["ra xa", "xa hon", "lui xa", "di xa"])) direction = "far";
    else if (has(s, ["trai", "lui", "ve sau"])) direction = "left";
    else if (has(s, ["phai", "tien", "ve truoc"])) direction = "right";
    else if (has(s, ["len", "len tren", "tren"])) direction = "up";
    else if (has(s, ["xuong", "xuong duoi", "duoi"])) direction = "down";
    let amount = 12; // % chiều rộng khung Unity
    if (has(s, ["mot chut", "mot ti", "mot it", "chut xiu", "ti xiu", "nhe"])) amount = 5;
    else if (has(s, ["nhieu", "that xa", "het co", "that nhieu"])) amount = 25;
    const back = has(s, ["qua lai", "di lai", "di ve", "chay qua chay lai", "qua roi lai"]);
    return { ...base, type: "move", direction, amount, back, defaulted: !dirWord };
  }

  if (has(s, ["dat", "them", "lay", "dua ra", "dua vao", "cho vao", "bo vao", "dat vao", "lap"]) && found)
    return { ...base, type: "place" };
  if (has(s, ["bo chon", "huy chon", "khong chon"])) return { ...base, type: "deselect" };
  if (has(s, ["chon", "lay", "cam", "select"]) && found) return { ...base, type: "select" };
  if (has(s, ["nhin tu tren", "goc nhin tren", "top view", "nhin tren xuong", "che do nhin tren", "ban do"])) return { ...base, type: "top_view" };
  if (has(s, ["can khung", "nhin toan bo", "nhin toan canh", "toan canh", "can giua", "thu khung"])) return { ...base, type: "frame" };
  if (has(s, ["mo khay", "dong khay", "khay", "danh sach chi tiet", "parts"])) return { ...base, type: "parts" };
  if (missing) return { ...base, type: "none" };
  return null;
}

export function parseCommand(text, ctx = {}) {
  const s = normalize(text);
  if (!s) return null;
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
  return { actions, reply: describe(actions) };
}

export const partName = i => PARTS.find(p => p.index === i)?.name ?? "vật đang chọn";
const DIR_VI = { left: "sang trái", right: "sang phải", up: "lên trên", down: "xuống dưới", near: "lại gần", far: "ra xa", cw: "theo chiều kim đồng hồ", ccw: "ngược chiều kim đồng hồ" };

export function describeOne(a) {
  const who = a.part != null ? partName(a.part) : "vật đang chọn";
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
      ? `Cảnh hiện tại (Cầu Rồng) không có "${a.missing}". Các chi tiết có: ${PARTS.map(p => p.name).join(", ")}`
      : "Không có thao tác";
    default: return a.type;
  }
}
export function describe(actions) {
  const parts = actions.map(describeOne);
  return parts.length === 1 ? parts[0] + "." : parts.slice(0, -1).join(", ") + ", sau đó " + parts.at(-1).charAt(0).toLowerCase() + parts.at(-1).slice(1) + ".";
}
