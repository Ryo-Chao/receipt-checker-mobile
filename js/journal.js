// 領収書から仕訳を作り、CSVを書き出す（PC版 journal.py と同じ内容を JavaScript に移したもの）
// 前提：課税事業者・本則課税・税込経理。登録番号が印字されていれば「適格」とみなす。
import { resolveTaxLines } from "./checks.js";

export const DEFAULT_ACCOUNTS = [
  "消耗品費", "事務用品費", "会議費", "交際費", "福利厚生費", "旅費交通費", "通信費",
  "新聞図書費", "研修費", "広告宣伝費", "支払手数料", "荷造運賃", "水道光熱費",
  "修繕費", "車両費", "租税公課", "雑費", "仕入高",
];
export const CREDIT_ACCOUNTS = ["現金", "未払金", "普通預金", "立替金", "仮払金", "預け金"];

// 適格請求書発行事業者以外からの仕入れの経過措置（令和8年度税制改正後）
const TRANSITION = [
  ["2023-10-01", "2026-09-30", 80],
  ["2026-10-01", "2028-09-30", 70],
  ["2028-10-01", "2030-09-30", 50],
  ["2030-10-01", "2031-09-30", 30],
];

const KEYWORD_RULES = [
  [["ペン", "ノート", "ファイル", "封筒", "コピー用紙", "用紙", "テープ", "ホッチキス", "のり", "付箋",
    "クリップ", "インク", "トナー", "電池", "文具"], "事務用品費"],
  [["切手", "はがき", "ハガキ", "レターパック", "送料", "郵便", "宅急便", "ゆうパック"], "通信費"],
  [["電車", "バス", "タクシー", "乗車", "切符", "定期", "Suica", "ICOCA", "高速", "駐車"], "旅費交通費"],
  [["新聞", "雑誌", "書籍", "本 ", "文庫"], "新聞図書費"],
  [["ガソリン", "レギュラー", "ハイオク", "軽油", "洗車"], "車両費"],
  [["収入印紙", "印紙"], "租税公課"],
  [["手数料"], "支払手数料"],
];
const FOOD_HINTS = ["弁当", "おにぎり", "パン", "茶", "コーヒー", "水", "ジュース", "菓子", "飴", "牛乳",
  "サンド", "ランチ", "定食", "飲料"];

const fmt = (n) => Number(n).toLocaleString("en-US");

// Python の round()（偶数への丸め）と同じ結果にする
function pyRound(x) {
  const f = Math.floor(x);
  const d = x - f;
  if (Math.abs(d - 0.5) < 1e-9) return f % 2 === 0 ? f : f + 1;
  return Math.round(x);
}

function num(x) {
  if (x === null || x === undefined || typeof x === "boolean") return null;
  const v = parseFloat(String(x).replace(/,/g, ""));
  return Number.isFinite(v) && /^\s*-?[\d.]+(e[+-]?\d+)?\s*$/i.test(String(x).replace(/,/g, "")) ? pyRound(v) : null;
}

function validDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ""));
  if (!m) return null;
  const dt = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return dt.getUTCDate() === +m[3] && dt.getUTCMonth() === +m[2] - 1 ? s : null;
}

export function hasValidRegno(receipt) {
  const reg = String(receipt.registration_number || "").replace(/ /g, "").replace(/-/g, "").toUpperCase();
  return /^T\d{13}$/.test(reg);
}

export function deductionPct(date) {
  if (!date) return null;
  for (const [s, e, pct] of TRANSITION) if (s <= date && date <= e) return pct;
  return date > TRANSITION[TRANSITION.length - 1][1] ? 0 : 100;
}

export function invoiceLabel(receipt) {
  if (hasValidRegno(receipt)) return "適格";
  const pct = deductionPct(validDate(receipt.date));
  if (pct === null) return "区分記載（日付不明）";
  if (pct === 100) return "区分記載";
  return pct ? `区分記載（${pct}%控除）` : "区分記載（控除不可）";
}

export function ruleAccount(name, store = "") {
  const text = `${name} ${store}`;
  for (const [words, account] of KEYWORD_RULES) {
    const w = words.find((x) => text.includes(x));
    if (w) return [account, `品名に「${w}」があるため（ルールによる推定）`];
  }
  if (FOOD_HINTS.some((w) => name.includes(w)))
    return ["会議費", "飲食物のため。社内の打合せ用なら会議費、従業員向けなら福利厚生費（ルールによる推定）"];
  return ["消耗品費", "該当するルールがないため、ひとまず消耗品費（ルールによる推定）"];
}

export function defaultCreditAccount(pm) {
  pm = pm || "";
  if (!pm || pm.includes("現金")) return ["現金", "支払方法が現金のため"];
  return ["未払金", `支払方法が「${pm}」のため、立替・後払いとして未払金にしました（会社の運用に合わせて変更してください）`];
}

// 税率ごとの金額（税込）。印字の対象額があればそれを使う（Python版 rate_totals と同じ）
export function rateTotals(receipt) {
  const items = receipt.items || [];
  const total = num(receipt.total);
  const notes = [];
  const rateOf = (it) => (it.reduced_rate_mark ? 8 : 10);
  const itemSum = { 8: 0, 10: 0 };
  for (const it of items) { const a = num(it.amount); if (a !== null) itemSum[rateOf(it)] += a; }
  const linesByRate = {};
  // 印字の対象額が税込か税抜かは、税額との関係から判断する（checks.js resolveTaxLines）
  const resolved = resolveTaxLines(receipt);
  // 同じ税率の欄が2つ（内税分と外税分など）あれば足す
  for (const ln of resolved) linesByRate[ln.rate] = (linesByRate[ln.rate] || 0) + (ln.gross !== null ? ln.gross : ln.base);
  let printedOk = resolved.length > 0 && total !== null && resolved.every((ln) => ln.gross !== null)
    && resolved.reduce((s, ln) => s + ln.gross, 0) === total;
  const adj = (receipt.adjustments || []).map((x) => num(x.amount)).filter((a) => a !== null).reduce((s, a) => s + a, 0);
  let postAdj = 0;
  if (!printedOk && adj && resolved.length && total !== null && resolved.every((ln) => ln.gross !== null)
      && resolved.reduce((s, ln) => s + ln.gross, 0) + adj === total) {
    printedOk = true; postAdj = adj;  // 税を計算した後の値引（端数値引など）
  }
  // 印字の税率ごとの金額が合計と一致する → それだけを使う（※印の読み違いがあっても金額は崩れない）
  const present = printedOk ? [8, 10].filter((r) => r in linesByRate)
    : [8, 10].filter((r) => itemSum[r] !== 0 || r in linesByRate);
  const rateTotal = {};
  for (const r of present) {
    if (r in linesByRate) rateTotal[r] = linesByRate[r];
    else if (present.length === 1 && total !== null) {
      rateTotal[r] = total;
      notes.push(`${r}%の対象額の印字がないため、合計を${r}%の金額としました`);
    } else {
      rateTotal[r] = itemSum[r];
      notes.push(`${r}%の対象額の印字がないため、品目の合計を使いました`);
    }
  }
  if (postAdj) {
    let r = null;
    for (const k of [8, 10]) if (k in rateTotal && (r === null || rateTotal[k] > rateTotal[r])) r = k;
    rateTotal[r] += postAdj;
    notes.push(`税の計算後の値引 ${(postAdj >= 0 ? "+" : "") + fmt(postAdj)}円 を${r}%の金額に含めました`);
  }
  if (!present.length && total) {
    // 品目も税率も読めない（クレジット売上票など）：合計を10%として仮置きする
    rateTotal[10] = total;
    notes.push("税率が読み取れないため、合計を10%の金額として仮置きしました（要確認）");
  }
  return [rateTotal, notes];
}

export function buildJournal(receipt, creditAccount = null) {
  const items = receipt.items || [];
  const total = num(receipt.total);
  const notes = [];
  const isMark = (it) => !!it.reduced_rate_mark;

  // 1) 品目に勘定科目をそろえる（値引の行は、同じ税率の直前の品目と同じ科目）
  const accounts = [];
  items.forEach((it, i) => {
    let acc = it.account;
    const amt = num(it.amount);
    if (!acc && amt !== null && amt < 0) {
      for (let j = i - 1; j >= 0; j--) {
        if (isMark(items[j]) === isMark(it)) { acc = accounts[j]; break; }
      }
    }
    accounts.push(acc || "未設定");
  });

  // 2) 税率ごとの金額（税込）
  const rateOf = (it) => (isMark(it) ? 8 : 10);
  const [rateTotal, rateNotes] = rateTotals(receipt);
  notes.push(...rateNotes);
  const present = [8, 10].filter((r) => r in rateTotal);

  // 3) 税率ごとに、勘定科目別に按分
  const inv = invoiceLabel(receipt);
  const lines = [];
  for (const r of present) {
    let groups = new Map();
    items.forEach((it, j) => {
      const a = num(it.amount);
      if (a !== null && rateOf(it) === r) groups.set(accounts[j], (groups.get(accounts[j]) || 0) + a);
    });
    const target = rateTotal[r];
    let gsum = [...groups.values()].reduce((s, v) => s + v, 0);
    if (!groups.size) { groups = new Map([["未設定", target]]); gsum = target; }
    let alloc = new Map();
    if (gsum && gsum !== target) {
      notes.push(`${r}%の金額 ${fmt(target)}円 を、品目の金額の比率で勘定科目に按分しました`);
      for (const [acc, v] of groups) alloc.set(acc, pyRound(v * target / gsum));
      const diff = target - [...alloc.values()].reduce((s, v) => s + v, 0);
      if (diff) {
        let biggest = null;
        for (const [k, v] of alloc) if (biggest === null || v > alloc.get(biggest)) biggest = k;
        alloc.set(biggest, alloc.get(biggest) + diff);
      }
    } else alloc = new Map(groups);
    for (const [acc, amt] of alloc) {
      if (amt === 0) continue;
      lines.push({ debit_account: acc, rate: r, tax_category: `課税仕入${r}%` + (r === 8 ? "（軽減）" : ""), invoice: inv, amount: amt });
    }
  }

  if (creditAccount === null || creditAccount === undefined) [creditAccount] = defaultCreditAccount(receipt.payment_method);
  const debitTotal = lines.reduce((s, l) => s + l.amount, 0);
  const checks = [];
  if (total !== null) {
    const ok = debitTotal === total;
    checks.push({ title: "仕訳の金額 ＝ 領収書の合計", ok, detail: `借方合計 ${fmt(debitTotal)}円 ${ok ? "＝" : "≠"} 合計 ${fmt(total)}円` });
  }
  if (lines.some((l) => l.debit_account === "未設定"))
    checks.push({ title: "勘定科目が未設定", ok: false, detail: "勘定科目を選んでください" });

  const store = receipt.store_name || "";
  const names = items.filter((it) => num(it.amount) && num(it.amount) > 0).map((it) => String(it.name || "").trim());
  const memo = store + (names.length ? " " + names.slice(0, 3).join("・") + (names.length > 3 ? " ほか" : "") : "");
  return {
    date: receipt.date ?? null, lines, credit_account: creditAccount, credit_amount: debitTotal, memo, invoice: inv,
    registration_number: receipt.registration_number ?? null, checks, notes,
  };
}

// ---- CSV（Excel でそのまま開けるよう、UTF-8 の BOM 付き） ----
function csvCell(v) {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const dateSlash = (s) => (validDate(s) ? s.replace(/-/g, "/") : "");

export function toGenericCsv(entries) {
  const rows = [["伝票ID", "取引日", "行", "借方勘定科目", "借方税区分", "インボイス", "借方金額", "貸方勘定科目", "貸方金額", "摘要", "登録番号"]];
  for (const e of entries) {
    const j = e.journal;
    j.lines.forEach((l, idx) => {
      const n = idx + 1;
      rows.push([e.id, dateSlash(j.date), n, l.debit_account, l.tax_category, l.invoice, l.amount,
        n === 1 ? j.credit_account : "", n === 1 ? j.credit_amount : "", j.memo, j.registration_number || ""]);
    });
  }
  return "﻿" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

// ---- 表示モードに合わせた CSV（簡易・カスタム）。会計モードは toGenericCsv ----
// 1行＝領収書の中の費目（勘定科目）ひとつ。最後に費目ごとの合計をつける
export const VIEW_FIELDS = [
  ["date", "日付"], ["store_name", "店名"], ["registration_number", "登録番号"], ["payment_method", "支払方法"],
  ["time", "曜日・時刻"], ["items", "品目"], ["money", "小計・合計"], ["tender", "お預り・お釣り・点数・内税/外税"],
  ["tax", "税率ごとの内訳"], ["journal", "仕訳"],
];
const CSV_COLS = [   // [表示の欄, CSVの見出し, 値]
  ["date", "日付", (e, l) => dateSlash(e.journal.date)],
  ["store_name", "店名", (e) => (e.receipt || {}).store_name || ""],
  ["registration_number", "登録番号", (e) => e.journal.registration_number || ""],
  ["payment_method", "支払方法", (e) => (e.receipt || {}).payment_method || ""],
  ["time", "時刻", (e) => (e.receipt || {}).time || ""],
  ["items", "品目", (e) => e.journal.memo || ""],
];
export function toModeCsv(entries, mode, fields) {
  const on = new Set(mode === "custom" ? fields || [] : []);
  const cols = CSV_COLS.filter(([k]) => on.has(k));
  const withTax = on.has("tax");
  const rows = [[...cols.map((c) => c[1]), "費目", "金額", ...(withTax ? ["消費税"] : [])]];
  const sums = new Map();
  let total = 0;
  for (const e of entries) {
    for (const l of e.journal.lines || []) {
      const tax = Math.floor((l.amount * l.rate) / (100 + l.rate));
      rows.push([...cols.map((c) => c[2](e, l)), l.debit_account, l.amount, ...(withTax ? [tax] : [])]);
      sums.set(l.debit_account, (sums.get(l.debit_account) || 0) + l.amount);
      total += l.amount;
    }
  }
  const pad = cols.map(() => "");
  rows.push([]);
  rows.push([...pad, "費目ごとの合計", ""]);
  for (const [k, v] of sums) rows.push([...pad, k, v]);
  rows.push([...pad, "合計", total]);
  return "\ufeff" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
