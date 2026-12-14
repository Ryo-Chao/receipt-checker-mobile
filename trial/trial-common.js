// 試用（読み取りチェックの実験）で使う共通の処理：表示する行と、検算の「要確認」
import { runChecks } from "../js/checks.js";

const yen = (n) => (n === null || n === undefined || n === "" ? "—" : `¥${Number(n).toLocaleString("en-US")}`);

// 写真にあるのに読み取り結果にない項目（読み落とし）をタップしてもらう行
export const MISSING = "missing";
// 行のない項目（税の行が1つもない、など）の要確認は「読み落とし」の行に表示する
const MISSING_FIELDS = new Set(["tax_lines", "items", "adjustments"]);

// レシートの読み取り結果を、参加者がタップする「行」に分ける。id は正解（errors）と同じ書き方
export function rowsOf(r) {
  const rows = [];
  const sec = (label) => rows.push({ sec: true, label });
  sec("お店・日付");
  rows.push({ id: "store_name", label: "店名", value: r.store_name || "—" });
  rows.push({ id: "date", label: "日付", value: (r.date || "—") + (r.weekday_printed ? `（${r.weekday_printed}）` : "") });
  rows.push({ id: "registration_number", label: "登録番号", value: r.registration_number || "—" });
  sec("品目（「軽」は軽減税率8%）");
  (r.items || []).forEach((it, i) => {
    const q = it.quantity && it.quantity > 1 ? ` ×${it.quantity}` : "";
    rows.push({ id: `items[${i}]`, label: (it.name || "—") + q, value: yen(it.amount) + (it.reduced_rate_mark ? " 軽" : "") });
  });
  (r.adjustments || []).forEach((a, i) => rows.push({ id: `adjustments[${i}]`, label: a.name || "値引等", value: yen(a.amount) }));
  sec("合計・税");
  if (r.subtotal !== null && r.subtotal !== undefined) rows.push({ id: "subtotal", label: "小計", value: yen(r.subtotal) });
  (r.tax_lines || []).forEach((t, i) => rows.push({
    id: `tax_lines[${i}]`, label: `${t.rate}%対象`,
    value: `${yen(t.taxable_amount)}（税 ${yen(t.tax_amount)}）`,
  }));
  rows.push({ id: "total", label: "合計", value: yen(r.total) });
  sec("抜けているもの");
  rows.push({ id: MISSING, label: "写真にあるのに、上に出ていない行がある", value: "例：消費税・値引・品目" });
  return rows;
}

// 検算の結果を行ごとにまとめる：{ status: {行id: "suspect"|"doubt"}, failed: [{title, detail}] }
export function checksOf(r, today) {
  const res = runChecks(r, today);
  const status = {};
  const rank = { doubt: 1, suspect: 2 };
  for (const [field, st] of Object.entries(res.field_status || {})) {
    if (!rank[st]) continue;
    const m = field.match(/^(items|adjustments|tax_lines)\[(\d+)\]/);
    let row = m ? `${m[1]}[${m[2]}]` : field.split(".")[0];
    if (row === "weekday_printed") row = "date";  // 曜日は日付の行に表示している
    if (MISSING_FIELDS.has(row)) row = MISSING;
    if (!status[row] || rank[st] > rank[status[row]]) status[row] = st;
  }
  const failed = [], seen = new Set();
  for (const e of res.equations) {
    if (e.ok || e.level === "info") continue;
    const key = `${e.title}：${e.detail}`;
    if (seen.has(key)) continue;
    seen.add(key);
    failed.push({ title: e.title, detail: e.detail });
  }
  return { status, failed };
}

export function encodeResult(obj) {
  const s = unescape(encodeURIComponent(JSON.stringify(obj)));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeResult(code) {
  const b = code.trim().replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(decodeURIComponent(escape(atob(b + "===".slice((b.length + 3) % 4)))));
}
