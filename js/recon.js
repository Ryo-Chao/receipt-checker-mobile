// 入金消込：入金明細と請求書の照合結果（AIの提案）を、金額・名義・日付で検算し、仕訳を作る。
// AIは呼ばない（AIの呼び出しは recon_ai.js）。ブラウザでも Node でも動く。

// 振込手数料としてよくある金額（先方が差し引いて振り込む分）
export const COMMON_FEES = [110, 132, 145, 154, 165, 198, 220, 242, 275, 297, 330, 352, 385, 407, 440, 495, 550, 605, 660, 715, 770, 825, 880, 935, 990];
const FEE_MAX = 1100;          // これを超える差額は手数料とは考えにくい
export const FEE_ACCOUNTS = ["支払手数料", "売上値引"];

// ---------------------------------------------------------------- CSV
export function parseCsv(text) {
  text = String(text || "").replace(/^﻿/, "");
  const rows = [];
  let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((x) => x.trim() !== "")) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== "")) rows.push(row);
  return rows.map((r) => r.map((x) => x.trim()));
}

// Shift_JIS の CSV（銀行の明細に多い）も読めるようにする
export function decodeBytes(buf) {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const utf8 = new TextDecoder("utf-8").decode(u8);
  if (!utf8.includes("�")) return utf8;
  try { return new TextDecoder("shift_jis").decode(u8); } catch { return utf8; }
}

const toNum = (s) => {
  if (s === null || s === undefined) return null;
  if (typeof s === "number") return Number.isFinite(s) ? Math.round(s) : null;
  const t = String(s).normalize("NFKC").replace(/[,，円¥\\\s]/g, "").replace(/^\((.*)\)$/, "-$1");
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  return Math.round(Number(t));
};

export function toISODate(s) {
  const t = String(s || "").normalize("NFKC").trim();
  let m = t.match(/^(\d{4})[\/\-.年](\d{1,2})[\/\-.月](\d{1,2})/);
  if (!m) m = t.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (!m) {
    const r = t.match(/^R(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{1,2})/i) || t.match(/^令和(\d{1,2})年(\d{1,2})月(\d{1,2})/);
    if (r) m = [r[0], String(2018 + Number(r[1])), r[2], r[3]];
  }
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function findCol(header, names) {
  const h = header.map((x) => x.normalize("NFKC").replace(/\s/g, ""));
  for (const n of names) {
    const i = h.findIndex((x) => x === n);
    if (i >= 0) return i;
  }
  for (const n of names) {
    const i = h.findIndex((x) => x.includes(n));
    if (i >= 0) return i;
  }
  return -1;
}

// 銀行の入金明細。列名がゆれても読めるようにする。出金だけの行は除く。
export function parseDeposits(text) {
  const rows = parseCsv(text);
  if (rows.length < 2) return { items: [], errors: ["行がありません"] };
  const head = rows[0];
  const cDate = findCol(head, ["日付", "取引日", "入金日", "年月日", "勘定日"]);
  const cIn = findCol(head, ["入金額", "入金", "お預り金額", "預入金額", "お預入金額", "受入金額"]);
  const cAmt = cIn >= 0 ? cIn : findCol(head, ["金額"]);
  const cName = findCol(head, ["振込依頼人", "依頼人", "振込人", "名義", "摘要", "内容", "お取引内容"]);
  const cMemo = findCol(head, ["メモ", "備考"]);
  const errors = [];
  if (cDate < 0) errors.push("日付の列が見つかりません");
  if (cAmt < 0) errors.push("入金額の列が見つかりません");
  if (cName < 0) errors.push("振込依頼人（名義）の列が見つかりません");
  if (errors.length) return { items: [], errors };
  const items = [];
  rows.slice(1).forEach((r, i) => {
    const amount = toNum(r[cAmt]);
    if (!amount || amount <= 0) return;
    items.push({ id: `D${items.length + 1}`, date: toISODate(r[cDate]), amount, payer: r[cName] || "", memo: cMemo >= 0 ? r[cMemo] || "" : "", line: i + 2 });
  });
  return { items, errors };
}

// 未回収の請求書一覧
export function parseInvoices(text) {
  const rows = parseCsv(text);
  if (rows.length < 2) return { items: [], errors: ["行がありません"] };
  const head = rows[0];
  const cNo = findCol(head, ["請求番号", "請求書番号", "伝票番号", "番号", "No"]);
  const cCust = findCol(head, ["取引先名", "取引先", "得意先名", "得意先", "顧客名", "請求先"]);
  const cKana = findCol(head, ["フリガナ", "カナ", "ふりがな", "読み", "取引先カナ"]);
  const cDate = findCol(head, ["請求日", "発行日", "計上日"]);
  const cDue = findCol(head, ["支払期日", "期日", "入金予定日", "支払期限"]);
  const cAmt = findCol(head, ["請求額", "請求金額", "未回収額", "残高", "金額"]);
  const errors = [];
  if (cCust < 0) errors.push("取引先の列が見つかりません");
  if (cAmt < 0) errors.push("請求額の列が見つかりません");
  if (errors.length) return { items: [], errors };
  const items = [];
  rows.slice(1).forEach((r, i) => {
    const amount = toNum(r[cAmt]);
    if (!amount) return;
    const id = (cNo >= 0 && r[cNo]) ? r[cNo] : `I${items.length + 1}`;
    items.push({ id, customer: r[cCust] || "", kana: cKana >= 0 ? r[cKana] || "" : "", date: cDate >= 0 ? toISODate(r[cDate]) : null,
                 due: cDue >= 0 ? toISODate(r[cDue]) : null, amount, line: i + 2 });
  });
  const seen = new Set();
  for (const it of items) { if (seen.has(it.id)) errors.push(`請求番号「${it.id}」が重複しています`); seen.add(it.id); }
  return { items, errors };
}

// ---------------------------------------------------------------- 名義（カナ）の比較
const SMALL = { "ァ": "ア", "ィ": "イ", "ゥ": "ウ", "ェ": "エ", "ォ": "オ", "ャ": "ヤ", "ュ": "ユ", "ョ": "ヨ", "ッ": "ツ", "ヮ": "ワ", "ヵ": "カ", "ヶ": "ケ" };
// 振込名義での法人格の略称（ｶ)＝株式会社 など）
const LEGAL_ABBR = ["セイキヨウ", "キヨウ", "シホウ", "シヤ", "ザイ", "ガク", "フク", "トク", "ギヨ", "ノウ", "ダイ", "ベン", "ゼイ", "カ", "ユ", "ド", "メ", "シ", "イ", "ソ", "ギ"];
const LEGAL_FULL = ["カブシキガイシヤ", "カブシキカイシヤ", "ユウゲンガイシヤ", "ゴウドウガイシヤ", "ゴウシガイシヤ", "ゴウメイガイシヤ", "イツパンシヤダンホウジン", "イツパンザイダンホウジン", "イリヨウホウジン", "シヤカイフクシホウジン", "ガツコウホウジン"];
const LEGAL_KANJI = /株式会社|有限会社|合同会社|合資会社|合名会社|一般社団法人|一般財団法人|公益社団法人|公益財団法人|医療法人社団|医療法人|社会福祉法人|学校法人|特定非営利活動法人|NPO法人|\(株\)|\(有\)|\(同\)|㈱|㈲/g;

export function kanaKey(s) {
  let t = String(s || "").normalize("NFKC").toUpperCase();
  t = t.replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));   // ひらがな→カタカナ
  t = t.replace(/[ァィゥェォャュョッヮヵヶ]/g, (c) => SMALL[c]);
  t = t.replace(/[\s　・･.,、。「」"'`]/g, "");
  const abbr = LEGAL_ABBR.join("|");
  t = t.replace(new RegExp(`\\((?:${abbr})\\)`, "g"), "")
       .replace(new RegExp(`^(?:${abbr})\\)`), "")
       .replace(new RegExp(`\\((?:${abbr})$`), "");
  for (const f of LEGAL_FULL) t = t.split(f).join("");
  t = t.replace(/[()ー\-－‐―─~〜]/g, "");
  return t;
}

export function stripLegal(name) {
  return String(name || "").normalize("NFKC").replace(LEGAL_KANJI, "").replace(/\s|　/g, "");
}

function bigrams(s) {
  const out = [];
  for (let i = 0; i < s.length - 1; i++) out.push(s.slice(i, i + 2));
  return out;
}

// 0〜1。1 は同じ。片方がもう片方を含む（支店名つきなど）ときは 0.9
export function nameSimilarity(a, b) {
  const x = kanaKey(a), y = kanaKey(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const [s, l] = x.length <= y.length ? [x, y] : [y, x];
  if (s.length >= 4 && l.includes(s)) return 0.9;
  const bx = bigrams(x), by = bigrams(y);
  if (!bx.length || !by.length) return 0;
  const pool = [...by];
  let common = 0;
  for (const g of bx) { const k = pool.indexOf(g); if (k >= 0) { common++; pool.splice(k, 1); } }
  return (2 * common) / (bx.length + by.length);
}

// ---------------------------------------------------------------- AIの照合結果の検算
const fmt = (n) => Number(n).toLocaleString("en-US");
const sum = (arr) => arr.reduce((s, v) => s + v, 0);

// result: { matches:[{deposit_ids, invoice_ids, fee, kind, payer_relation, reason, confidence}],
//           unmatched_deposits:[{deposit_id, reason, suggestion}], readings:[{customer, kana}] }
export function checkReconciliation(deposits, invoices, result, today = null) {
  const D = new Map(deposits.map((d) => [d.id, d]));
  const I = new Map(invoices.map((v) => [v.id, v]));
  const readings = new Map();
  for (const r of result?.readings || []) if (r && r.customer) readings.set(stripLegal(r.customer), r.kana || "");
  const kanaOf = (inv) => {
    if (inv.kana) return { kana: inv.kana, byAI: false };
    const k = readings.get(stripLegal(inv.customer));
    return { kana: k || "", byAI: !!k };
  };

  const useD = new Map(), useI = new Map();
  const rawMatches = (result?.matches || []).filter((m) => m && Array.isArray(m.deposit_ids) && Array.isArray(m.invoice_ids));
  rawMatches.forEach((m, k) => {
    for (const id of m.deposit_ids) useD.set(id, [...(useD.get(id) || []), k]);
    for (const id of m.invoice_ids) useI.set(id, [...(useI.get(id) || []), k]);
  });

  const matches = rawMatches.map((m, k) => {
    const checks = [];
    const add = (title, level, detail) => checks.push({ title, level, detail });
    const deps = m.deposit_ids.map((id) => D.get(id)).filter(Boolean);
    const invs = m.invoice_ids.map((id) => I.get(id)).filter(Boolean);
    const missing = [...m.deposit_ids.filter((id) => !D.has(id)), ...m.invoice_ids.filter((id) => !I.has(id))];
    if (missing.length) add("明細・請求書が実在する", "ng", `一覧にない番号：${missing.join("、")}`);
    if (!deps.length || !invs.length) {
      add("入金と請求書の両方がある", "ng", "入金か請求書が空です");
      return { index: k, ai: m, deposits: deps, invoices: invs, checks, level: "ng", diff: null, fee: 0, remaining: 0 };
    }
    const dep = sum(deps.map((d) => d.amount)), inv = sum(invs.map((v) => v.amount));
    const diff = inv - dep;
    const partial = m.kind === "partial";
    const aiFee = Number.isFinite(m.fee) ? m.fee : 0;

    // 1) 金額
    if (partial) {
      if (diff > 0) add("一部入金", "warn", `入金 ${fmt(dep)}円 ／ 請求 ${fmt(inv)}円。残り ${fmt(diff)}円 は未回収のまま残します`);
      else add("一部入金", "ng", `AIは一部入金としていますが、入金 ${fmt(dep)}円 は請求 ${fmt(inv)}円 以上です`);
    } else {
      const ok = dep + aiFee === inv;
      add("入金額 ＋ 差し引かれた額 ＝ 請求額", ok ? "ok" : "ng",
          `${fmt(dep)} ＋ ${fmt(aiFee)} ＝ ${fmt(dep + aiFee)}円 ${ok ? "＝" : "≠"} 請求 ${fmt(inv)}円` + (ok ? "" : `（実際の差額は ${fmt(diff)}円）`));
      // 2) 差額の大きさ
      if (diff === 0) add("差額", "ok", "差額なし（請求どおりの入金）");
      else if (diff < 0) add("差額", "ng", `請求より ${fmt(-diff)}円 多く入金されています（過入金・別の請求との合算の可能性）`);
      else if (COMMON_FEES.includes(diff)) add("差額は振込手数料として自然か", "ok", `差額 ${fmt(diff)}円（よくある振込手数料の額）`);
      else if (diff <= FEE_MAX) add("差額は振込手数料として自然か", "warn", `差額 ${fmt(diff)}円 は、よくある振込手数料の額ではありません`);
      else add("差額は振込手数料として自然か", "ng", `差額 ${fmt(diff)}円 は手数料にしては大きい（値引・相殺・一部入金の可能性）`);
    }

    // 3) 名義
    const custs = [...new Set(invs.map((v) => stripLegal(v.customer)))];
    if (custs.length > 1) add("請求書が同じ取引先", "ng", `違う取引先の請求書をまとめています：${invs.map((v) => v.customer).join("、")}`);
    const payer = deps.map((d) => d.payer).join(" / ");
    const { kana, byAI } = kanaOf(invs[0]);
    if (!kana) add("振込名義 ＝ 取引先", "warn", `「${invs[0].customer}」の読みがわからず、名義「${payer}」と比べられません`);
    else {
      const sim = Math.min(...deps.map((d) => nameSimilarity(d.payer, kana)));
      const note = byAI ? `（取引先の読み「${kana}」はAIの推定）` : "";
      const det = `名義「${payer}」 ／ 取引先「${invs[0].customer}」${note}`;
      if (sim >= 0.85) add("振込名義 ＝ 取引先", "ok", det);
      else if (m.payer_relation === "different") add("振込名義 ＝ 取引先", "warn", `${det}。名義が違います（AIの説明：${m.reason || "なし"}）`);
      else add("振込名義 ＝ 取引先", sim >= 0.5 ? "warn" : "ng", `${det}。名義が${sim >= 0.5 ? "少し" : ""}違います`);
    }

    // 4) 日付
    const firstInv = invs.map((v) => v.date).filter(Boolean).sort()[0];
    const lastDep = deps.map((d) => d.date).filter(Boolean).sort().slice(-1)[0];
    if (firstInv && lastDep) {
      if (lastDep < firstInv) add("入金日 ≧ 請求日", "warn", `入金 ${lastDep} が請求 ${firstInv} より前です（前受金の可能性）`);
      else add("入金日 ≧ 請求日", "ok", `入金 ${lastDep} ／ 請求 ${firstInv}`);
    }

    // 5) 重複
    const dupD = m.deposit_ids.filter((id) => (useD.get(id) || []).length > 1);
    const dupI = m.invoice_ids.filter((id) => (useI.get(id) || []).length > 1);
    if (dupD.length || dupI.length) add("同じ入金・請求書を重ねて使っていない", "ng", `ほかの照合でも使われています：${[...dupD, ...dupI].join("、")}`);

    // 6) 同じ取引先・同じ金額の請求がほかにもある（どれの支払いか紛らわしい）
    const usedI = new Set(useI.keys());
    for (const v of invs) {
      const twins = invoices.filter((x) => x.id !== v.id && x.amount === v.amount && stripLegal(x.customer) === stripLegal(v.customer));
      if (twins.length) {
        const open = twins.filter((x) => !usedI.has(x.id));
        add("どの請求書の支払いか", "warn", `同じ取引先・同じ金額の請求 ${twins.map((x) => x.id + (x.date ? `（${x.date}）` : "")).join("、")} もあります${open.length ? "（こちらは未回収のまま）" : ""}`);
      }
    }

    // 7) 読みが同じ別の取引先に、同じ金額の請求がある（工業／興業 など。名義のカナでは区別できない）
    for (const v of invs) {
      const kv = kanaKey(kanaOf(v).kana);
      if (!kv) continue;
      const homo = invoices.filter((x) => x.amount === v.amount && stripLegal(x.customer) !== stripLegal(v.customer) && kanaKey(kanaOf(x).kana) === kv);
      if (homo.length) add("名義で取引先を区別できるか", "warn", `読みが同じ「${homo.map((x) => x.customer).join("、")}」にも同じ金額の請求（${homo.map((x) => x.id).join("、")}）があります`);
    }

    // 8) AIの自信
    if (m.confidence === "low") add("AIの自信", "warn", "AIが「自信が低い」としています");

    const level = checks.some((c) => c.level === "ng") ? "ng" : checks.some((c) => c.level === "warn") ? "warn" : "ok";
    return { index: k, ai: m, deposits: deps, invoices: invs, checks, level, diff,
             fee: partial ? 0 : Math.max(diff, 0), remaining: partial ? Math.max(diff, 0) : 0 };
  });

  // 照合されなかった入金
  const matchedD = new Set(rawMatches.flatMap((m) => m.deposit_ids));
  const aiUnmatched = new Map((result?.unmatched_deposits || []).filter((u) => u && u.deposit_id).map((u) => [u.deposit_id, u]));
  const unmatched = deposits.filter((d) => !matchedD.has(d.id)).map((d) => {
    const u = aiUnmatched.get(d.id);
    return { deposit: d, reason: u ? u.reason || "" : "（AIはこの入金に触れませんでした）", suggestion: u ? u.suggestion || "" : "", mentioned: !!u };
  });

  // 未回収の請求書（一部入金の残りも含む）
  const matchedI = new Set(rawMatches.flatMap((m) => m.invoice_ids));
  const open = invoices.filter((v) => !matchedI.has(v.id)).map((v) => ({ invoice: v, overdue: !!(today && v.due && v.due < today) }));
  for (const m of matches) if (m.remaining > 0) open.push({ invoice: m.invoices[0], remaining: m.remaining, partial: true, overdue: !!(today && m.invoices[0].due && m.invoices[0].due < today) });

  const counts = { matches: matches.length, ok: matches.filter((m) => m.level === "ok").length,
                   review: matches.filter((m) => m.level !== "ok").length, unmatched: unmatched.length, open: open.length };
  return { matches, unmatched, open, counts };
}

// ---------------------------------------------------------------- 仕訳
// 確定した照合1件 → 振替伝票の行（借方・貸方）
export function buildReconJournal(m, feeAccount = "支払手数料", bankAccount = "普通預金") {
  const dep = sum(m.deposits.map((d) => d.amount)), inv = sum(m.invoices.map((v) => v.amount));
  const date = m.deposits.map((d) => d.date).filter(Boolean).sort().slice(-1)[0] || null;
  const cust = stripLegal(m.invoices[0]?.customer || "") || m.invoices[0]?.customer || "";
  const debit = [{ account: bankAccount, sub: "", tax: "対象外", amount: dep }];
  const credit = [];
  const diff = inv - dep;
  if (m.ai.kind === "partial") credit.push({ account: "売掛金", sub: cust, tax: "対象外", amount: dep });
  else {
    if (diff > 0) debit.push({ account: feeAccount, sub: "", tax: feeAccount === "売上値引" ? "課税売上10%（値引）" : "課税仕入10%", amount: diff });
    credit.push({ account: "売掛金", sub: cust, tax: "対象外", amount: inv });
    if (diff < 0) credit.push({ account: "仮受金", sub: cust, tax: "対象外", amount: -diff });
  }
  const memo = `${cust} 入金（${m.invoices.map((v) => v.id).join("・")}）` + (m.ai.kind === "partial" ? " 一部入金" : "");
  const ok = sum(debit.map((l) => l.amount)) === sum(credit.map((l) => l.amount));
  return { date, debit, credit, memo, balanced: ok };
}

function csvCell(v) {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function reconJournalCsv(entries) {
  const rows = [["伝票ID", "取引日", "借方勘定科目", "借方補助科目", "借方税区分", "借方金額", "貸方勘定科目", "貸方補助科目", "貸方税区分", "貸方金額", "摘要"]];
  for (const { id, journal: j } of entries) {
    const n = Math.max(j.debit.length, j.credit.length);
    for (let i = 0; i < n; i++) {
      const d = j.debit[i] || {}, c = j.credit[i] || {};
      rows.push([id, (j.date || "").replace(/-/g, "/"), d.account || "", d.sub || "", d.tax || "", d.amount ?? "",
                 c.account || "", c.sub || "", c.tax || "", c.amount ?? "", j.memo]);
    }
  }
  return "﻿" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
