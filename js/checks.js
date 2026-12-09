// 領収書の検算ロジック（PC版 checks.py と同じ内容を JavaScript に移したもの）
// 印字された数字どうしの関係（等式）を使って、AIの読み取りミスを探す。

const WEEKDAYS_JA = "月火水木金土日";
const WEEKDAYS_EN = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"];

const FIELD_LABELS = {
  store_name: "店名", registration_number: "登録番号", date: "日付", weekday_printed: "曜日",
  time: "時刻", item_count_printed: "点数", subtotal: "小計", total: "合計", paid: "お預り",
  change: "お釣り", payment_method: "支払方法", tax_mode: "内税/外税",
};

// 軽減税率(8%)になりにくい品目のキーワード（※が付いていたら要確認）
const NON_REDUCED_KEYWORDS = [
  "ビール", "発泡酒", "酒", "ワイン", "焼酎", "ハイボール", "チューハイ", "サワー",
  "ウイスキー", "日本酒", "梅酒", "みりん", "レジ袋", "袋", "電池", "洗剤", "ティッシュ",
  "歯ブラシ", "シャンプー", "マスク", "ボールペン", "ノート", "タバコ", "たばこ",
  "医薬", "サプリ", "切手", "はがき", "ハガキ", "収入印紙", "雑誌",
];

const fmt = (n) => Number(n).toLocaleString("en-US");
const signed = (n) => (n >= 0 ? "+" : "") + fmt(n);
const fmt2 = (x) => x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function yen(n) {
  return n === null || n === undefined ? "（空欄）" : `${fmt(Math.trunc(n))}円`;
}

export function num(x) {
  if (x === null || x === undefined || typeof x === "boolean") return null;
  if (typeof x === "number") return Number.isFinite(x) ? Math.round(x) : null;
  const s = String(x).replace(/,/g, "").replace(/円/g, "").replace(/¥/g, "").replace(/￥/g, "").trim();
  return /^-?\d+$/.test(s) ? parseInt(s, 10) : null;
}

function roundingCandidates(v) {
  const set = new Set([Math.floor(v + 1e-9), Math.floor(v + 0.5), Math.ceil(v - 1e-9)]);
  return [...set].sort((a, b) => a - b);
}

function singleDigitChange(a, b) {
  const sa = String(Math.abs(a)), sb = String(Math.abs(b));
  if (sa.length !== sb.length || (a < 0) !== (b < 0)) return false;
  let n = 0;
  for (let i = 0; i < sa.length; i++) if (sa[i] !== sb[i]) n++;
  return n === 1;
}

export function corporateCheckDigitOk(d13) {
  const check = parseInt(d13[0], 10);
  const base = d13.slice(1);
  let total = 0;
  [...base].reverse().forEach((ch, idx) => {
    const n = idx + 1;
    total += parseInt(ch, 10) * (n % 2 === 1 ? 1 : 2);
  });
  return check === 9 - (total % 9);
}

// ---- 日付（タイムゾーンの影響を受けないよう、日数で扱う） ----
function parseISODate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s));
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3];
  return makeDate(y, mo, d);
}
function makeDate(y, mo, d) {
  if (mo < 1 || mo > 12 || d < 1 || y < 1) return null;
  const t = Date.UTC(y, mo - 1, d);
  const dt = new Date(t);
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return { y, mo, d, days: Math.round(t / 86400000) };
}
const weekday = (D) => (new Date(D.days * 86400000).getUTCDay() + 6) % 7; // 月=0
const iso = (D) => `${String(D.y).padStart(4, "0")}-${String(D.mo).padStart(2, "0")}-${String(D.d).padStart(2, "0")}`;
export function todayISO() {
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`;
}

function eq(id, title, fields, ok, detail, opt = {}) {
  return { id, title, fields: [...fields], ok, detail, level: opt.level || "error", hint: opt.hint ?? null,
           suspects: opt.suspects ? [...opt.suspects] : [], candidates: opt.candidates ? [...opt.candidates] : [] };
}

const isMark = (it) => !!(it && it.reduced_rate_mark);

export function runChecks(r, today) {
  const T = parseISODate(today || todayISO());
  const eqs = [];
  const items = r.items || [];
  const adjustments = r.adjustments || [];
  const taxLines = r.tax_lines || [];
  const taxMode = r.tax_mode || "unknown";

  const itemAmounts = items.map((it) => num(it.amount));
  const itemsOk = items.length > 0 && itemAmounts.every((a) => a !== null);
  const itemsSum = itemsOk ? itemAmounts.reduce((s, a) => s + a, 0) : null;
  const adjSum = adjustments.map((a) => num(a.amount)).filter((a) => a !== null).reduce((s, a) => s + a, 0);
  const adjFields = adjustments.map((_, i) => `adjustments[${i}].amount`);
  const itemFields = items.map((_, i) => `items[${i}].amount`);

  const subtotal = num(r.subtotal), total = num(r.total), paid = num(r.paid), change = num(r.change);

  // 1. 品目の合計 = 小計（小計がなければ合計）
  if (itemsOk) {
    let tName = null, tField = null, target = null, expected = null;
    if (subtotal !== null) { tName = "小計"; tField = "subtotal"; target = subtotal; expected = itemsSum; }
    else if (total !== null && taxMode !== "exclusive") { tName = "合計"; tField = "total"; target = total; expected = itemsSum + adjSum; }
    if (target !== null) {
      const diff = expected - target;
      const ok = diff === 0;
      let hint = null, suspects = [], cands = [];
      if (!ok) [hint, suspects, cands] = locateItemError(items, itemAmounts, diff);
      const extra = tField === "total" && adjustments.length ? ` ＋ 値引等 ${yen(adjSum)}` : "";
      eqs.push(eq("items_sum", `品目の合計 ＝ ${tName}`,
        [...itemFields, ...(tField === "total" ? adjFields : []), tField], ok,
        `品目の合計 ${yen(itemsSum)}${extra} ${ok ? "＝" : "≠"} ${tName} ${yen(target)}` + (ok ? "" : `（差 ${signed(diff)}円）`),
        { hint, suspects, candidates: cands }));
    }
  }

  // 2. 小計 ＋ 値引等 ＝ 合計（内税のとき）
  if (subtotal !== null && total !== null && taxMode !== "exclusive") {
    const expected = subtotal + adjSum;
    const ok = expected === total;
    const label = `小計 ${yen(subtotal)}` + (adjustments.length ? ` ＋ 値引等 ${yen(adjSum)}` : "");
    eqs.push(eq("subtotal_total", adjustments.length ? "小計 ＋ 値引等 ＝ 合計" : "小計 ＝ 合計",
      ["subtotal", ...adjFields, "total"], ok,
      `${label} ${ok ? "＝" : "≠"} 合計 ${yen(total)}` + (ok ? "" : `（差 ${signed(expected - total)}円）`)));
  }

  // 3. 税率ごとの対象額と税額
  const bases = [];
  taxLines.forEach((tl, i) => {
    const rate = num(tl.rate), base = num(tl.taxable_amount), tax = num(tl.tax_amount);
    if (rate !== 8 && rate !== 10) return;
    if (base !== null) bases.push([i, rate, base, tax]);
    if (base !== null && tax !== null && (taxMode === "inclusive" || taxMode === "exclusive")) {
      const exact = taxMode === "inclusive" ? base * rate / (100 + rate) : base * rate / 100;
      const formula = taxMode === "inclusive" ? `${yen(base)} × ${rate}/${100 + rate}` : `${yen(base)} × ${rate}/100`;
      const cands = roundingCandidates(exact);
      const ok = cands.includes(tax);
      eqs.push(eq(`tax_amount_${i}`, `${rate}%の税額`,
        [`tax_lines[${i}].taxable_amount`, `tax_lines[${i}].tax_amount`], ok,
        `${formula} ＝ ${fmt2(exact)}円 → 端数処理後 ${cands.map(fmt).join("/")}円、印字は ${yen(tax)}` + (ok ? "" : "（合わない）")));
    }
  });

  // 3b. 対象額の印字がないとき
  const validLines = taxLines.map((tl, i) => [i, tl]).filter(([, tl]) => [8, 10].includes(num(tl.rate)));
  for (const [i, tl] of validLines) {
    const rate = num(tl.rate), base = num(tl.taxable_amount), tax = num(tl.tax_amount);
    if (base !== null || tax === null || !(taxMode === "inclusive" || taxMode === "exclusive")) continue;
    let est = null, src = null, fields = [];
    if (validLines.length === 1) {
      if (taxMode === "inclusive" && total !== null) { est = total; src = "合計"; fields = ["total"]; }
      else if (taxMode === "exclusive" && subtotal !== null) { est = subtotal + adjSum; src = "小計"; fields = ["subtotal", ...adjFields]; }
    } else if (itemsOk && !adjustments.length) {
      const group = itemAmounts.map((a, j) => [j, a]).filter(([j]) => isMark(items[j]) === (rate === 8));
      if (group.length) {
        est = group.reduce((s, [, a]) => s + a, 0);
        src = rate === 8 ? "※印の品目の合計" : "※印なしの品目の合計";
        fields = group.map(([j]) => `items[${j}].amount`);
      }
    }
    if (est === null) continue;
    const exact = taxMode === "inclusive" ? est * rate / (100 + rate) : est * rate / 100;
    const frac = taxMode === "inclusive" ? `${rate}/${100 + rate}` : `${rate}/100`;
    const cands = roundingCandidates(exact);
    const ok = cands.includes(tax);
    eqs.push(eq(`tax_amount_est_${i}`, `${rate}%の税額（対象額の印字なし：${src}から計算）`,
      [...fields, `tax_lines[${i}].tax_amount`], ok,
      `${src} ${yen(est)} × ${frac} ＝ ${fmt2(exact)}円 → 端数処理後 ${cands.map(fmt).join("/")}円、印字は ${yen(tax)}` + (ok ? "" : "（合わない）")));
  }

  // 4. 税率ごとの対象額の合計 ＝ 合計
  if (bases.length && total !== null && (taxMode === "inclusive" || taxMode === "exclusive")) {
    const baseSum = bases.reduce((s, b) => s + b[2], 0);
    let fields = bases.map(([i]) => `tax_lines[${i}].taxable_amount`);
    let expected = null, text = "";
    if (taxMode === "inclusive") {
      expected = baseSum;
      text = bases.map(([, r_, b]) => `${r_}%対象 ${yen(b)}`).join(" ＋ ");
    } else if (!bases.some((b) => b[3] === null)) {
      expected = baseSum + bases.reduce((s, b) => s + b[3], 0);
      fields = fields.concat(bases.map(([i]) => `tax_lines[${i}].tax_amount`));
      text = bases.map(([, r_, b, t]) => `${r_}%対象 ${yen(b)} ＋ 税 ${yen(t)}`).join(" ＋ ");
    }
    if (expected !== null) {
      const ok = expected === total;
      eqs.push(eq("bases_total", "税率ごとの金額の合計 ＝ 合計", [...fields, "total"], ok,
        `${text} ${ok ? "＝" : "≠"} 合計 ${yen(total)}` + (ok ? "" : `（差 ${signed(expected - total)}円）`)));
    }
    if (taxMode === "exclusive" && subtotal !== null) {
      const ok = baseSum === subtotal + adjSum;
      eqs.push(eq("bases_subtotal", "税抜の対象額の合計 ＝ 小計",
        [...bases.map(([i]) => `tax_lines[${i}].taxable_amount`), "subtotal", ...adjFields], ok,
        `対象額の合計 ${yen(baseSum)} ${ok ? "＝" : "≠"} 小計 ${yen(subtotal + adjSum)}`));
    }
  }

  // 5. ※印（軽減税率）の品目の合計 ＝ 8%対象額
  if (itemsOk && bases.length && (taxMode === "inclusive" || taxMode === "exclusive") && !adjustments.length) {
    const byRate = {};
    for (const [i, r_, b] of bases) byRate[r_] = [i, b];
    const reducedSum = itemAmounts.reduce((s, a, j) => s + (isMark(items[j]) ? a : 0), 0);
    const standardSum = itemAmounts.reduce((s, a, j) => s + (isMark(items[j]) ? 0 : a), 0);
    const markFields = items.map((_, i) => `items[${i}].reduced_rate_mark`);
    for (const [rate, s, label] of [[8, reducedSum, "※印の品目"], [10, standardSum, "※印なしの品目"]]) {
      if (!(rate in byRate)) continue;
      const [i, b] = byRate[rate];
      const ok = s === b;
      let hint = null, suspects = [], cands = [];
      if (!ok) {
        const d = s - b;
        const wantMark = (rate === 8) === (d > 0);
        const act = wantMark ? "読み過ぎ" : "読み落とし";
        itemAmounts.forEach((a, j) => {
          const it = items[j];
          if (a === Math.abs(d) && isMark(it) === wantMark)
            cands.push([`items[${j}].reduced_rate_mark`, `「${it.name}」${yen(a)} の※印の${act}なら合う`]);
          const inGroup = isMark(it) === (rate === 8);
          if (inGroup && a - d !== a && singleDigitChange(a, a - d))
            cands.push([`items[${j}].amount`, `「${it.name}」${yen(a)} が本当は ${yen(a - d)} なら合う（1桁の読み間違い）`]);
        });
        if (cands.length) [hint, suspects, cands] = candsToHint(cands);
        else hint = "※印の読み落とし・読み過ぎ、または品目金額の読み間違いの可能性";
      }
      const amountFields = items.map((it, j) => [it, j]).filter(([it]) => isMark(it) === (rate === 8)).map(([, j]) => `items[${j}].amount`);
      eqs.push(eq(`rate_split_${rate}`, `${label}の合計 ＝ ${rate}%対象額`,
        [...markFields, ...amountFields, `tax_lines[${i}].taxable_amount`], ok,
        `${label}の合計 ${yen(s)} ${ok ? "＝" : "≠"} ${rate}%対象額 ${yen(b)}` + (ok ? "" : `（差 ${signed(s - b)}円）`),
        { hint, suspects, candidates: cands }));
    }
  }

  // 6. お預り − お釣り ＝ 合計
  if (paid !== null && total !== null) {
    const ch = change !== null ? change : 0;
    const ok = paid - ch === total;
    eqs.push(eq("paid_change", "お預り − お釣り ＝ 合計",
      change !== null ? ["paid", "change", "total"] : ["paid", "total"], ok,
      `お預り ${yen(paid)} − お釣り ${yen(ch)} ＝ ${yen(paid - ch)} ${ok ? "＝" : "≠"} 合計 ${yen(total)}`));
  }

  // 7. 点数 ＝ 品目の数
  const count = num(r.item_count_printed);
  if (count !== null && items.length) {
    let n = 0;
    items.forEach((it, j) => {
      const a = itemAmounts[j];
      if (a !== null && a < 0) return;
      const q = num(it.quantity);
      n += q && q > 0 ? q : 1;
    });
    const ok = n === count;
    eqs.push(eq("item_count", "点数 ＝ 品目の数",
      ["item_count_printed", ...items.map((_, i) => `items[${i}].quantity`)], ok,
      `読み取った品目 ${n}点 ${ok ? "＝" : "≠"} 印字の点数 ${count}点`,
      { level: "warn", hint: ok ? null : "品目の読み落とし・重複の可能性" }));
  }

  // 8. 日付と曜日
  let D = null;
  if (r.date) {
    D = parseISODate(r.date);
    if (!D) eqs.push(eq("date_format", "日付の形式", ["date"], false, `日付「${r.date}」を日付として読めない`, { level: "warn" }));
  }
  const wd = String(r.weekday_printed || "").trim().toUpperCase();
  if (D && wd) {
    const actual = WEEKDAYS_JA[weekday(D)];
    let printed = null;
    if (WEEKDAYS_JA.includes(wd[0])) printed = WEEKDAYS_JA.indexOf(wd[0]);
    else if (WEEKDAYS_EN.includes(wd.slice(0, 3))) printed = WEEKDAYS_EN.indexOf(wd.slice(0, 3));
    if (printed !== null) {
      const ok = printed === weekday(D);
      let hint = null;
      if (!ok) {
        const alts = dateAlternatives(D, printed, T);
        hint = alts.length ? "日付の数字の読み間違いの可能性。曜日が合う候補: " + alts.join("、")
          : "日付の数字（特に年・日）の読み間違い、または曜日の読み間違いの可能性";
      }
      eqs.push(eq("weekday", "日付と曜日", ["date", "weekday_printed"], ok,
        `${iso(D)} は${actual}曜日、印字は「${r.weekday_printed}」` + (ok ? "" : "（合わない）"), { hint }));
    }
  }
  if (D) {
    if (D.days > T.days) {
      eqs.push(eq("date_future", "日付が未来でない", ["date"], false, `${iso(D)} は今日（${iso(T)}）より後`,
        { level: "error", hint: "年や月の読み間違いの可能性" }));
    } else if (T.days - D.days > 400) {
      eqs.push(eq("date_old", "日付が古すぎない", ["date"], false, `${iso(D)} は1年以上前`,
        { level: "warn", hint: "年の読み間違いでないか確認" }));
    }
  }

  // 9. ※印と品目名
  items.forEach((it, i) => {
    const name = String(it.name || "");
    if (isMark(it)) {
      const hit = NON_REDUCED_KEYWORDS.find((k) => name.includes(k));
      if (hit) eqs.push(eq(`rate_name_${i}`, "軽減税率の対象として自然か",
        [`items[${i}].reduced_rate_mark`, `items[${i}].name`], false,
        `「${name}」に※印（8%）が付いている。「${hit}」は通常10%`,
        { level: "warn", hint: "※印の読み過ぎ、または品目名の読み間違いの可能性" }));
    }
  });

  // 10. 登録番号の形式
  const reg = String(r.registration_number || "").replace(/ /g, "").replace(/-/g, "").toUpperCase();
  if (reg) {
    if (!/^T\d{13}$/.test(reg)) {
      eqs.push(eq("regno_format", "登録番号の形式（T＋13桁）", ["registration_number"], false,
        `「${r.registration_number}」は T＋数字13桁 の形になっていない`, { level: "error", hint: "桁の読み落とし・読み過ぎの可能性" }));
    } else if (!corporateCheckDigitOk(reg.slice(1))) {
      eqs.push(eq("regno_checkdigit", "登録番号のチェックデジット", ["registration_number"], false,
        `${reg} は法人番号のチェックデジット規則に合わない`,
        { level: "warn", hint: "数字の読み間違いの可能性（個人事業者の番号なら問題ない場合もある）" }));
    } else {
      eqs.push(eq("regno_checkdigit", "登録番号のチェックデジット", ["registration_number"], true,
        `${reg} は法人番号のチェックデジット規則に合う`, { level: "info" }));
    }
  }

  // 11. AI自身が「読みにくい」と申告した項目
  for (const f of r.unreadable_fields || []) {
    eqs.push(eq(`unreadable_${f}`, "AIが読みにくいと申告", [f], false, `${fieldLabel(r, f)} はAIが「はっきり読めない」と申告した`, { level: "warn" }));
  }

  return summarize(r, eqs);
}

function locateItemError(items, amounts, diff) {
  let cands = [];
  amounts.forEach((a, i) => {
    if (a === null) return;
    const corrected = a - diff;
    if (corrected !== a && singleDigitChange(a, corrected))
      cands.push([`items[${i}].amount`, `「${items[i].name}」${yen(a)} が本当は ${yen(corrected)} なら合う（1桁の読み間違い）`]);
  });
  if (!cands.length) {
    amounts.forEach((a, i) => {
      if (a !== null && a === diff)
        cands.push([`items[${i}].amount`, `差額が「${items[i].name}」${yen(a)} と同じ（行の重複・読み過ぎの可能性）`]);
    });
  }
  if (!cands.length) return [diff < 0 ? `差額 ${fmt(-diff)}円 の品目を読み落としている可能性` : null, [], []];
  return candsToHint(cands);
}

function dateAlternatives(D, weekdayIdx, T) {
  const s = `${String(D.y).padStart(4, "0")}${String(D.mo).padStart(2, "0")}${String(D.d).padStart(2, "0")}`;
  const out = [];
  for (let pos = 0; pos < s.length; pos++) {
    for (const ch of "0123456789") {
      if (ch === s[pos]) continue;
      const t = s.slice(0, pos) + ch + s.slice(pos + 1);
      const c = makeDate(+t.slice(0, 4), +t.slice(4, 6), +t.slice(6));
      if (!c) continue;
      if (weekday(c) === weekdayIdx && c.days <= T.days && T.days - c.days <= 400) out.push(c);
    }
  }
  out.sort((a, b) => Math.abs(a.days - D.days) - Math.abs(b.days - D.days));
  return out.slice(0, 3).map((c) => `${c.mo}/${c.d}`);
}

function candsToHint(cands) {
  if (cands.length > 3) return ["差額から候補が多すぎて行を特定できない", [], cands];
  return [cands.map(([, t]) => t).join("／"), cands.map(([f]) => f), cands];
}

export function fieldLabel(r, path) {
  let m = /^items\[(\d+)\](?:\.(\w+))?$/.exec(path);
  if (m) {
    const i = +m[1];
    const items = r.items || [];
    const name = i < items.length ? items[i].name : "?";
    const sub = { amount: "金額", quantity: "数量", reduced_rate_mark: "※印", name: "品目名" }[m[2] || ""] || "";
    return `品目${i + 1}「${name}」${sub}`;
  }
  m = /^tax_lines\[(\d+)\]\.(\w+)$/.exec(path);
  if (m) {
    const i = +m[1];
    const tls = r.tax_lines || [];
    const rate = i < tls.length ? tls[i].rate : "?";
    const sub = { taxable_amount: "対象額", tax_amount: "税額" }[m[2]] || m[2];
    return `${rate}%${sub}`;
  }
  m = /^adjustments\[(\d+)\]\.amount$/.exec(path);
  if (m) return `値引等${+m[1] + 1}`;
  return FIELD_LABELS[path] || path;
}

function summarize(r, eqs) {
  const passedFirst = new Set(eqs.filter((e) => e.ok).flatMap((e) => e.fields));
  for (const e of eqs) {
    if (e.candidates.length) {
      const remaining = e.candidates.filter((c) => !passedFirst.has(c[0]));
      if (remaining.length && remaining.length < e.candidates.length) {
        [e.hint, e.suspects] = candsToHint(remaining);
      }
    }
  }
  const passed = new Set(), failed = new Set(), weak = new Set(), strong = new Set();
  for (const e of eqs) {
    if (e.ok) { e.fields.forEach((f) => passed.add(f)); continue; }
    if (e.level === "info") continue;
    if (e.suspects.length) {
      e.suspects.forEach((f) => strong.add(f));
      e.fields.filter((f) => !e.suspects.includes(f)).forEach((f) => weak.add(f));
    } else e.fields.forEach((f) => failed.add(f));
  }
  const status = {};
  for (const f of new Set([...failed, ...passed, ...strong, ...weak])) {
    if (strong.has(f) && passed.has(f)) status[f] = "doubt";
    else if (strong.has(f)) status[f] = "suspect";
    else if (failed.has(f) && !passed.has(f)) status[f] = "suspect";
    else if (failed.has(f)) status[f] = "doubt";
    else if (weak.has(f) && !passed.has(f)) status[f] = "doubt";
    else status[f] = "verified";
  }
  const weights = { error: 3, warn: 1 };
  const score = eqs.filter((e) => !e.ok).reduce((s, e) => s + (weights[e.level] || 0), 0);
  const labels = {};
  for (const f of Object.keys(status)) labels[f] = fieldLabel(r, f);
  return {
    equations: eqs.map(({ candidates, ...rest }) => rest),
    field_status: status,
    field_labels: labels,
    score,
    n_checks: eqs.filter((e) => e.level !== "info" || e.ok).length,
    n_fail: eqs.filter((e) => !e.ok && e.level !== "info").length,
  };
}
