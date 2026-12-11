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
  "ウイスキー", "日本酒", "梅酒", "みりん", "レジ袋", "ポリ袋", "ごみ袋", "ゴミ袋", "紙袋", "電池", "洗剤", "ティッシュ",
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

// 品目名に酒などの語があっても食品（8%）であることが多い言い回し
const REDUCED_OK_WORDS = ["みりん風", "ノンアル", "のんある", "風味", "香る", "酒粕", "酒まんじゅう", "酒饅頭", "酒万頭", "料理酒", "レーズン"];

// 点数に数えない店がある品目（レジ袋・ショッパーなど）
const BAG_KEYWORDS = ["レジ袋", "レジブクロ", "紙袋", "バッグ", "ショッパ"];

function taxExact(base, rate, basis) {
  return basis === "gross" ? base * rate / (100 + rate) : base * rate / 100;
}

export function validTaxLines(r) {
  return (r.tax_lines || []).map((tl, i) => [i, tl]).filter(([, tl]) => [8, 10].includes(num(tl.rate)));
}

// 税率ごとの行について、印字の「対象額」が税込か税抜かを、税額との関係から判断する（Python版 resolve_tax_lines と同じ）
export function resolveTaxLines(r) {
  const taxMode = r.tax_mode || "unknown";
  const def = taxMode === "exclusive" ? "net" : taxMode === "inclusive" ? "gross" : null;
  const lines = [];
  for (const [i, tl] of validTaxLines(r)) {
    const rate = num(tl.rate), base = num(tl.taxable_amount), tax = num(tl.tax_amount);
    if (base === null) continue;
    let opts, fit;
    if (tax !== null) {
      opts = ["gross", "net"].filter((b) => roundingCandidates(taxExact(base, rate, b)).includes(tax));
      fit = opts.length > 0;
      if (!opts.length) opts = [def || "gross"];
    } else {
      opts = [def]; fit = null;
    }
    lines.push({ i, rate, base, tax, fit, opts });
  }
  const grossOf = (ln, b) => b === "gross" ? ln.base : (b === "net" && ln.tax !== null ? ln.base + ln.tax : null);
  const netOf = (ln, b) => b === "net" ? ln.base : (b === "gross" && ln.tax !== null ? ln.base - ln.tax : null);
  let choice = null;
  const total = num(r.total);
  if (total !== null && lines.some((ln) => ln.opts.length > 1)) {
    let combos = [[]];
    for (const ln of lines) combos = combos.flatMap((c) => ln.opts.map((b) => [...c, b]));
    for (const c of combos) {
      const g = lines.map((ln, k) => grossOf(ln, c[k]));
      if (!g.includes(null) && g.reduce((a, b) => a + b, 0) === total) { choice = c; break; }
    }
  }
  return lines.map((ln, k) => {
    let b;
    if (choice) b = choice[k];
    else if (ln.opts.length > 1 && ln.opts.includes(def)) b = def;
    else b = ln.opts[0];
    return { i: ln.i, rate: ln.rate, base: ln.base, tax: ln.tax, fit: ln.fit, basis: b, gross: grossOf(ln, b), net: netOf(ln, b) };
  });
}

// 内税/外税を、AIの読み取りより数字の関係を優先して決める
export function effectiveTaxMode(r) {
  const subtotal = num(r.subtotal), total = num(r.total);
  const adj = (r.adjustments || []).map((a) => num(a.amount)).filter((a) => a !== null).reduce((s, a) => s + a, 0);
  const taxes = validTaxLines(r).map(([, tl]) => num(tl.tax_amount));
  const taxsum = taxes.length && !taxes.includes(null) ? taxes.reduce((s, t) => s + t, 0) : null;
  if (subtotal !== null && total !== null) {
    if (subtotal + adj === total) return "inclusive";
    if (taxsum !== null && subtotal + adj + taxsum === total) return "exclusive";
    if (adj && taxsum !== null && subtotal + taxsum === total && subtotal !== total) return "exclusive";  // 値引が小計の前にあるレシート
    const known = taxes.filter((t) => t !== null);
    const ks = known.reduce((s, t) => s + t, 0);
    if (taxsum === null && known.length && ks && subtotal + adj + ks === total) return "exclusive";  // 少額の税率は税額が印字されないことがある
  }
  return r.tax_mode || "unknown";
}

function eq(id, title, fields, ok, detail, opt = {}) {
  return { id, title, fields: [...fields], ok, detail, level: opt.level || "error", hint: opt.hint ?? null,
           suspects: opt.suspects ? [...opt.suspects] : [], candidates: opt.candidates ? [...opt.candidates] : [] };
}

const isMark = (it) => !!(it && it.reduced_rate_mark);

// ---------------------------------------------------------------- 二次読取（別のモデルでもう一度読んだ結果との比較）
const cleanRegno = (s) => String(s || "").replace(/[\s\-\u200b-\u200d\ufeff]/g, "").toUpperCase();
const cleanName = (s) => String(s || "").normalize("NFKC").toLowerCase().replace(/[\s\u3000・･.,、。()（）「」\-ー_/]/g, "");

function dice(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const bg = (x) => { const o = []; for (let i = 0; i < x.length - 1; i++) o.push(x.slice(i, i + 2)); return o.length ? o : [x]; };
  const ga = bg(a), gb = bg(b), pool = [...gb];
  let common = 0;
  for (const g of ga) { const k = pool.indexOf(g); if (k >= 0) { pool.splice(k, 1); common++; } }
  return (2 * common) / (ga.length + gb.length);
}

function align(xs, ys) {
  const n = xs.length, m = ys.length;
  const L = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    L[i][j] = xs[i] !== null && xs[i] === ys[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (xs[i] !== null && xs[i] === ys[j]) { out.push([i, j]); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) i++;
    else j++;
  }
  return out;
}

export function compareReadings(r, s) {
  const eqs = [];
  const SECOND = "別のモデル";
  const diff = (id, title, fields, detail, level = "warn") => eqs.push(eq(id, title, fields, false, detail, { level }));
  const f = (v) => (Number.isInteger(v) ? yen(v) : (v !== null && v !== undefined && v !== "" ? String(v) : "空欄"));

  const a = cleanName(r.store_name), b = cleanName(s.store_name);
  if (a && b && !b.includes(a) && !a.includes(b) && dice(a, b) < 0.5)
    diff("second_store_name", "二次読取：店名", ["store_name"], `${SECOND}は「${s.store_name}」と読んだ`);
  if (s.date && r.date !== s.date)
    diff("second_date", "二次読取：日付", ["date"], `${SECOND}は ${s.date} と読んだ（いまの値：${r.date || "空欄"}）`);
  const ra = cleanRegno(r.registration_number), sb = cleanRegno(s.registration_number);
  if (sb && ra !== sb && /^T\d{13}$/.test(sb) && corporateCheckDigitOk(sb.slice(1))) diff("second_regno", "二次読取：登録番号", ["registration_number"], `${SECOND}は ${sb} と読んだ（いまの値：${ra || "空欄"}）`);
  for (const [k, label] of [["subtotal", "小計"], ["total", "合計"]]) {
    const va = num(r[k]), vb = num(s[k]);
    if (vb !== null && va !== vb && !(k === "subtotal" && va === null)) diff(`second_${k}`, `二次読取：${label}`, [k], `${SECOND}は ${f(vb)} と読んだ（いまの値：${f(va)}）`);
  }

  const ia = r.items || [], ib = s.items || [];
  const xa = ia.map((it) => num(it.amount)), xb = ib.map((it) => num(it.amount));
  const pairs = align(xa, xb);
  const ma = new Set(pairs.map((p) => p[0])), mb = new Set(pairs.map((p) => p[1]));
  for (const [i, j] of pairs) {
    const ka = !!ia[i].reduced_rate_mark, kb = !!ib[j].reduced_rate_mark;
    if (ka !== kb) diff(`second_items[${i}].mark`, "二次読取：軽減税率の印", [`items[${i}].reduced_rate_mark`],
      `「${ia[i].name}」を${SECOND}は${kb ? "軽減税率（8%）" : "10%"}と読んだ`);
  }
  let restA = ia.map((_, i) => i).filter((i) => !ma.has(i) && xa[i] !== null);
  let restB = ib.map((_, j) => j).filter((j) => !mb.has(j) && xb[j] !== null);
  // 値引等：金額の集まりで比べる（対応のつかないものを先に出しておく）
  const aa = (r.adjustments || []).map((x) => num(x.amount)), ab = (s.adjustments || []).map((x) => num(x.amount));
  const pool = [...ab];
  let onlyA = [];
  aa.forEach((v, i) => {
    const k = pool.indexOf(v);
    if (k >= 0) pool.splice(k, 1); else onlyA.push(i);
  });
  // 同じ値引を、片方は「品目」（マイナスの行）、もう片方は「値引等」に入れただけのものは、違いにしない
  for (const i of [...restA]) {
    if (xa[i] < 0) {
      const k = pool.findIndex((v) => v !== null && Math.abs(v) === -xa[i]);
      if (k >= 0) { pool.splice(k, 1); restA = restA.filter((x) => x !== i); }
    }
  }
  for (const j of [...restB]) {
    if (xb[j] < 0) {
      const hit = onlyA.find((i) => aa[i] !== null && Math.abs(aa[i]) === -xb[j]);
      if (hit !== undefined) { onlyA = onlyA.filter((x) => x !== hit); restB = restB.filter((x) => x !== j); }
    }
  }
  const usedB = new Set();
  for (const i of restA) {
    const lo = Math.max(-1, ...pairs.filter(([ii]) => ii < i).map(([, jj]) => jj));
    const hi = Math.min(ib.length, ...pairs.filter(([ii]) => ii > i).map(([, jj]) => jj));
    const cand = restB.filter((j) => lo < j && j < hi && !usedB.has(j));
    if (cand.length) {
      const j = cand[0]; usedB.add(j);
      diff(`second_items[${i}].amount`, "二次読取：品目の金額", [`items[${i}].amount`],
        `「${ia[i].name}」${f(xa[i])} を、${SECOND}は「${ib[j].name}」${f(xb[j])} と読んだ`);
    } else {
      diff(`second_items[${i}].extra`, "二次読取：品目", [`items[${i}].amount`],
        `「${ia[i].name}」${f(xa[i])} は、${SECOND}の読み取りにない（読み過ぎの可能性）`);
    }
  }
  for (const j of restB) {
    if (usedB.has(j)) continue;
    diff(`second_missing_item_${j}`, "二次読取：品目の読み落とし", [], `${SECOND}は「${ib[j].name}」${f(xb[j])} も品目として読んだ（読み落としの可能性）`);
  }

  for (const i of onlyA) diff(`second_adjustments[${i}]`, "二次読取：値引等", [`adjustments[${i}].amount`], `値引等 ${f(aa[i])} は、${SECOND}の読み取りにない`);
  for (const v of pool) {
    if (v === null) continue;
    const x = (s.adjustments || []).find((y) => num(y.amount) === v);
    diff(`second_missing_adj_${v}`, "二次読取：値引等の読み落とし", [], `${SECOND}は「${x ? x.name : ""}」${f(v)} も値引等として読んだ（読み落としの可能性）`);
  }

  const byRate = (x) => {
    const out = new Map();
    (x.tax_lines || []).forEach((tl, i) => { const rate = num(tl.rate); if (rate !== null && !out.has(rate)) out.set(rate, [i, tl]); });
    return out;
  };
  const ta = byRate(r), tb = byRate(s);
  for (const [rate, [, tlb]] of tb) {
    if (!ta.has(rate)) {
      const vals = [num(tlb.taxable_amount) !== null ? `対象額 ${f(num(tlb.taxable_amount))}` : "",
                    num(tlb.tax_amount) !== null ? `税額 ${f(num(tlb.tax_amount))}` : ""].filter(Boolean).join("・");
      if (vals) diff(`second_missing_tax_${rate}`, `二次読取：${rate}%の行`, [], `${SECOND}は ${rate}% の${vals} を読んだ（読み落としの可能性）`);
      continue;
    }
    const [i, tla] = ta.get(rate);
    for (const [k, label] of [["taxable_amount", "対象額"], ["tax_amount", "税額"]]) {
      const va = num(tla[k]), vb = num(tlb[k]);
      if (vb !== null && va !== vb) diff(`second_tax_lines[${i}].${k}`, `二次読取：${rate}%の${label}`, [`tax_lines[${i}].${k}`],
        `${SECOND}は ${rate}%の${label}を ${f(vb)} と読んだ（いまの値：${f(va)}）`);
    }
  }
  return eqs;
}

export function runChecks(r, today, second = null) {
  const T = parseISODate(today || todayISO());
  const eqs = [];
  const items = r.items || [];
  const adjustments = r.adjustments || [];
  const taxMode = effectiveTaxMode(r);
  const lines = resolveTaxLines(r);
  const validLines = validTaxLines(r);
  const allBased = validLines.length > 0 && lines.length === validLines.length;

  const itemAmounts = items.map((it) => num(it.amount));
  const itemsOk = items.length > 0 && itemAmounts.every((a) => a !== null);
  const itemsSum = itemsOk ? itemAmounts.reduce((s, a) => s + a, 0) : null;
  const adjSum = adjustments.map((a) => num(a.amount)).filter((a) => a !== null).reduce((s, a) => s + a, 0);
  const adjFields = adjustments.map((_, i) => `adjustments[${i}].amount`);
  const itemFields = items.map((_, i) => `items[${i}].amount`);

  const subtotal = num(r.subtotal), total = num(r.total), paid = num(r.paid), change = num(r.change);
  const taxes = validLines.map(([i, tl]) => [i, num(tl.tax_amount)]);
  const taxsum = taxes.length && taxes.every(([, t]) => t !== null) ? taxes.reduce((s, [, t]) => s + t, 0) : null;

  // 小計と合計の間にある値引（値引の位置は 1. で判断する）
  let postAdj = adjSum, postFields = adjFields, postAny = adjustments.length > 0;

  // 1. 品目の合計 = 小計（小計がなければ合計）
  if (itemsOk) {
    let tName = null, tField = null, target = null, expected = null;
    if (subtotal !== null) { tName = "小計"; tField = "subtotal"; target = subtotal; expected = itemsSum; }
    else if (total !== null && taxMode !== "exclusive") { tName = "合計"; tField = "total"; target = total; expected = itemsSum + adjSum; }
    if (target !== null) {
      let diff = expected - target;
      let ok = diff === 0;
      // 品目が税抜で印字され、小計（合計）が税込のレシート：品目の合計＋消費税＝小計 なら合っている
      let known = taxes.filter(([, t]) => t !== null);
      let ktax = known.reduce((s, [, t]) => s + t, 0);
      let netItems = !ok && ktax !== 0 && diff + ktax === 0;
      if (!ok && !netItems && tField === "total") {
        // 内税と外税が混ざったレシート：品目の合計＋外税＝合計
        const ext = lines.filter((ln) => ln.basis === "net" && ln.tax !== null).map((ln) => [ln.i, ln.tax]);
        const etax = ext.reduce((s, [, t]) => s + t, 0);
        if (etax && diff + etax === 0 && lines.some((ln) => ln.basis === "gross")) { netItems = true; known = ext; ktax = etax; }
      }
      // 逆に、品目が税込で小計が税抜のレシート：品目の合計−消費税＝小計
      const grossItems = !ok && !netItems && tField === "subtotal" && ktax !== 0 && diff - ktax === 0;
      // 値引の位置はどちらでもよい：値引等が小計の前にある／マイナスの品目行が小計の後にある
      const negLines = itemAmounts.map((a, j) => [j, a]).filter(([, a]) => a < 0);
      const negSum = negLines.reduce((s, [, a]) => s + a, 0);
      const before = !ok && !netItems && !grossItems && tField === "subtotal" && adjustments.length > 0 && diff + adjSum === 0;
      const after = !ok && !netItems && !grossItems && !before && tField === "subtotal" && negLines.length > 0 && diff - negSum === 0;
      if (before) { postAdj = 0; postFields = []; postAny = false; }
      else if (after) { postAdj = adjSum + negSum; postAny = true; postFields = [...adjFields, ...negLines.map(([j]) => `items[${j}].amount`)]; }
      if (netItems || grossItems || before || after) { ok = true; diff = 0; }
      let hint = null, suspects = [], cands = [];
      if (!ok) [hint, suspects, cands] = locateItemError(items, itemAmounts, diff);
      let extra = tField === "total" && adjustments.length ? ` ＋ 値引等 ${yen(adjSum)}` : "";
      if (netItems) extra += ` ＋ 消費税 ${yen(ktax)}（品目は税抜で印字）`;
      if (grossItems) extra += ` − 消費税 ${yen(ktax)}（品目は税込、小計は税抜で印字）`;
      if (before) extra += ` ＋ 値引等 ${yen(adjSum)}（値引は小計の前）`;
      if (after) extra += ` − 値引の行 ${yen(negSum)}（値引は小計の後）`;
      eqs.push(eq("items_sum", `品目の合計 ＝ ${tName}`,
        [...itemFields, ...(tField === "total" || before ? adjFields : []), tField,
         ...(netItems || grossItems ? known.map(([i]) => `tax_lines[${i}].tax_amount`) : [])], ok,
        `品目の合計 ${yen(itemsSum)}${extra} ${ok ? "＝" : "≠"} ${tName} ${yen(target)}` + (ok ? "" : `（差 ${signed(diff)}円）`),
        { hint, suspects, candidates: cands }));
    }
  }

  // 2. 小計と合計（内税：小計＝合計、外税：小計＋消費税＝合計）
  if (subtotal !== null && total !== null) {
    if (taxMode !== "exclusive") {
      let expected = subtotal + postAdj;
      let ok = expected === total;
      let label = `小計 ${yen(subtotal)}` + (postAny ? ` ＋ 値引等 ${yen(postAdj)}` : "");
      let title = postAny ? "小計 ＋ 値引等 ＝ 合計" : "小計 ＝ 合計";
      let fields = ["subtotal", ...postFields, "total"];
      // 内税と外税が混ざったレシート（例：料理は内税、飲み物は外税）：小計 ＋ 外税 ＝ 合計
      const ext = lines.filter((ln) => ln.basis === "net" && ln.tax !== null);
      const extSum = ext.reduce((a, ln) => a + ln.tax, 0);
      if (!ok && ext.length && lines.some((ln) => ln.basis === "gross") && expected + extSum === total) {
        ok = true; expected += extSum;
        label += ` ＋ 外税 ${yen(extSum)}`;
        title = title.replace(" ＝ 合計", " ＋ 外税 ＝ 合計");
        fields = ["subtotal", ...postFields, ...ext.map((ln) => `tax_lines[${ln.i}].tax_amount`), "total"];
      }
      eqs.push(eq("subtotal_total", title, fields, ok,
        `${label} ${ok ? "＝" : "≠"} 合計 ${yen(total)}` + (ok ? "" : `（差 ${signed(expected - total)}円）`)));
    } else if (taxsum !== null) {
      const expected = subtotal + postAdj + taxsum;
      const ok = expected === total;
      const label = `小計 ${yen(subtotal)}` + (postAny ? ` ＋ 値引等 ${yen(postAdj)}` : "") + ` ＋ 消費税 ${yen(taxsum)}`;
      eqs.push(eq("subtotal_tax_total", postAny ? "小計 ＋ 値引等 ＋ 消費税 ＝ 合計" : "小計 ＋ 消費税 ＝ 合計",
        ["subtotal", ...postFields, ...taxes.map(([i]) => `tax_lines[${i}].tax_amount`), "total"], ok,
        `${label} ${ok ? "＝" : "≠"} 合計 ${yen(total)}` + (ok ? "" : `（差 ${signed(expected - total)}円）`)));
    } else if (subtotal + postAdj !== total) {
      // 外税なのに、消費税の額が読み取れていない税率がある
      const known = taxes.filter(([, t]) => t !== null);
      const ktax = known.reduce((a, [, t]) => a + t, 0);
      const ok = subtotal + postAdj + ktax === total;
      const diff = total - subtotal - postAdj;
      let detail;
      if (ok) detail = `小計 ${yen(subtotal + postAdj)} ＋ 消費税 ${yen(ktax)} ＝ 合計 ${yen(total)}（税額の印字がない税率あり）`;
      else if (!known.length) detail = `小計 ${yen(subtotal + postAdj)} と合計 ${yen(total)} の差 ${signed(diff)}円 にあたる消費税が、読み取れていない`;
      else detail = `小計 ${yen(subtotal + postAdj)} と合計 ${yen(total)} の差 ${signed(diff)}円 に対して、読み取れた消費税は ${yen(ktax)}`;
      const tf = taxes.map(([i]) => `tax_lines[${i}].tax_amount`);
      eqs.push(eq("subtotal_tax_total", "小計 ＋ 消費税 ＝ 合計",
        ["subtotal", ...postFields, ...(tf.length ? tf : ["tax_lines"]), "total"], ok, detail));
    }
  }

  // 3. 税率ごとの対象額と税額（対象額が税込でも税抜でもよい）
  for (const ln of lines) {
    const { rate, base, tax, i } = ln;
    if (tax === null) continue;
    let detail;
    if (ln.fit) {
      const b = ln.basis;
      const exact = taxExact(base, rate, b);
      const cands = roundingCandidates(exact);
      const kind = b === "gross" ? "税込" : "税抜";
      const frac = b === "gross" ? `${rate}/${100 + rate}` : `${rate}/100`;
      detail = `${yen(base)}（${kind}）× ${frac} ＝ ${fmt2(exact)}円 → 端数処理後 ${cands.map(fmt).join("/")}円、印字は ${yen(tax)}`;
    } else {
      const eg = taxExact(base, rate, "gross"), en = taxExact(base, rate, "net");
      detail = `${yen(base)} を税込とみると × ${rate}/${100 + rate} ＝ ${fmt2(eg)}円、税抜とみると × ${rate}/100 ＝ ${fmt2(en)}円。印字は ${yen(tax)}（どちらにも合わない）`;
    }
    eqs.push(eq(`tax_amount_${i}`, `${rate}%の税額`,
      [`tax_lines[${i}].taxable_amount`, `tax_lines[${i}].tax_amount`], Boolean(ln.fit), detail));
  }

  // 3b. 対象額の印字がないとき：合計や品目から対象額を推定して税額を確かめる
  for (const [i, tl] of validLines) {
    const rate = num(tl.rate), base = num(tl.taxable_amount), tax = num(tl.tax_amount);
    if (base !== null || tax === null) continue;
    const options = [];
    if (validLines.length === 1) {
      if (taxMode !== "exclusive" && total !== null) options.push(["合計", total, "gross", ["total"]]);
      if (taxMode !== "inclusive" && subtotal !== null) options.push(["小計", subtotal + postAdj, "net", ["subtotal", ...postFields]]);
    } else if (itemsOk && !adjustments.length) {
      const group = itemAmounts.map((a, j) => [j, a]).filter(([j]) => isMark(items[j]) === (rate === 8));
      if (group.length) {
        const src = rate === 8 ? "※印の品目の合計" : "※印なしの品目の合計";
        const fields = group.map(([j]) => `items[${j}].amount`);
        const est = group.reduce((s, [, a]) => s + a, 0);
        if (taxMode !== "exclusive") options.push([src, est, "gross", fields]);
        if (taxMode !== "inclusive") options.push([src, est, "net", fields]);
      }
    }
    if (!options.length) continue;
    const hit = options.find((o) => roundingCandidates(taxExact(o[1], rate, o[2])).includes(tax)) || null;
    const [src, est, b, fields] = hit || options[0];
    const exact = taxExact(est, rate, b);
    const frac = b === "gross" ? `${rate}/${100 + rate}` : `${rate}/100`;
    const cands = roundingCandidates(exact);
    eqs.push(eq(`tax_amount_est_${i}`, `${rate}%の税額（対象額の印字なし：${src}から計算）`,
      [...fields, `tax_lines[${i}].tax_amount`], hit !== null,
      `${src} ${yen(est)} × ${frac} ＝ ${fmt2(exact)}円 → 端数処理後 ${cands.map(fmt).join("/")}円、印字は ${yen(tax)}` + (hit ? "" : "（合わない）")));
  }

  // 4. 税率ごとの金額（税込）の合計 ＝ 合計
  if (allBased && total !== null && lines.every((ln) => ln.gross !== null)) {
    const gsum = lines.reduce((s, ln) => s + ln.gross, 0);
    let fields = [...lines.map((ln) => `tax_lines[${ln.i}].taxable_amount`),
      ...lines.filter((ln) => ln.basis === "net").map((ln) => `tax_lines[${ln.i}].tax_amount`)];
    let text = lines.map((ln) => ln.basis === "gross" ? `${ln.rate}%対象 ${yen(ln.base)}`
      : `${ln.rate}%対象 ${yen(ln.base)} ＋ 税 ${yen(ln.tax)}`).join(" ＋ ");
    let ok = gsum === total;
    if (!ok && postAny && gsum + postAdj === total) {
      // 税を計算した後の値引（端数値引など）
      ok = true; text += ` ＋ 値引等 ${yen(postAdj)}`; fields = [...fields, ...postFields];
    }
    eqs.push(eq("bases_total", "税率ごとの金額の合計 ＝ 合計", [...fields, "total"], ok,
      `${text} ${ok ? "＝" : "≠"} 合計 ${yen(total)}` + (ok ? "" : `（差 ${signed(gsum - total)}円）`)));
  }
  if (allBased && taxMode === "exclusive" && subtotal !== null && lines.every((ln) => ln.net !== null)) {
    const nsum = lines.reduce((s, ln) => s + ln.net, 0);
    const fields = [...lines.map((ln) => `tax_lines[${ln.i}].taxable_amount`),
      ...lines.filter((ln) => ln.basis === "gross").map((ln) => `tax_lines[${ln.i}].tax_amount`)];
    let target = subtotal + postAdj;
    if (nsum !== target && postAny && nsum === subtotal) target = subtotal;  // 値引が税の計算の後にある
    const ok = nsum === target;
    eqs.push(eq("bases_subtotal", "税抜の対象額の合計 ＝ 小計", [...fields, "subtotal", ...postFields], ok,
      `税抜の対象額の合計 ${yen(nsum)} ${ok ? "＝" : "≠"} 小計 ${yen(target)}`));
  }

  // 5. ※印（軽減税率）の品目の合計 ＝ 8%対象額
  if (itemsOk && lines.length && !adjustments.length) {
    // 同じ税率の欄が2つある（内税分と外税分など）ときは合わせて比べる
    const groups = {};
    for (const ln of lines) (groups[ln.rate] = groups[ln.rate] || []).push(ln);
    const byRate = {};
    for (const [r_, g] of Object.entries(groups)) {
      if (!g.every((x) => x.basis !== null)) continue;
      byRate[r_] = { idx: g.map((x) => x.i), base: g.reduce((a, x) => a + x.base, 0),
        gross: g.every((x) => x.gross !== null) ? g.reduce((a, x) => a + x.gross, 0) : null,
        net: g.every((x) => x.net !== null) ? g.reduce((a, x) => a + x.net, 0) : null };
    }
    // 8%の欄しかなく、※印の付いた品目が1つもない → 全品目が8%（印を付けない店がある）
    const rk = Object.keys(byRate);
    const only8 = rk.length === 1 && rk[0] === "8" && new Set(lines.map((ln) => ln.rate)).size === 1 && !items.some(isMark);
    const in8 = only8 ? () => true : (it) => isMark(it);
    const reducedSum = itemAmounts.reduce((s, a, j) => s + (in8(items[j]) ? a : 0), 0);
    const standardSum = itemAmounts.reduce((s, a, j) => s + (in8(items[j]) ? 0 : a), 0);
    const markFields = items.map((_, i) => `items[${i}].reduced_rate_mark`);
    for (const [rate, s, label] of [[8, reducedSum, only8 ? "全品目" : "※印の品目"], [10, standardSum, "※印なしの品目"]]) {
      if (!(rate in byRate)) continue;
      const ln = byRate[rate];
      const idx = ln.idx;
      // 品目の金額は、外税のレシートなら税抜、内税なら税込で印字されることが多い。どちらに合ってもよい
      let primary = taxMode === "exclusive" ? ln.net : ln.gross;
      if (primary === null) primary = ln.base;
      const ok = [ln.gross, ln.net, ln.base].filter((v) => v !== null).includes(s);
      const b = ok ? s : primary;
      const kind = b === ln.gross ? "税込" : (b === ln.net ? "税抜" : "印字どおり");
      const derived = b !== ln.base;
      let hint = null, suspects = [], cands = [];
      if (!ok) {
        const d = s - b;
        const wantMark = (rate === 8) === (d > 0);
        const act = wantMark ? "読み過ぎ" : "読み落とし";
        itemAmounts.forEach((a, j) => {
          const it = items[j];
          if (a === Math.abs(d) && isMark(it) === wantMark)
            cands.push([`items[${j}].reduced_rate_mark`, `「${it.name}」${yen(a)} の※印の${act}なら合う`]);
          const inGroup = in8(it) === (rate === 8);
          if (inGroup && a - d !== a && singleDigitChange(a, a - d))
            cands.push([`items[${j}].amount`, `「${it.name}」${yen(a)} が本当は ${yen(a - d)} なら合う（1桁の読み間違い）`]);
        });
        if (cands.length) [hint, suspects, cands] = candsToHint(cands);
        else hint = "※印の読み落とし・読み過ぎ、または品目金額の読み間違いの可能性";
      }
      const amountFields = items.map((it, j) => [it, j]).filter(([it]) => in8(it) === (rate === 8)).map(([, j]) => `items[${j}].amount`);
      eqs.push(eq(`rate_split_${rate}`, `${label}の合計 ＝ ${rate}%対象額`,
        [...markFields, ...amountFields, ...idx.map((i) => `tax_lines[${i}].taxable_amount`),
         ...(derived ? idx.map((i) => `tax_lines[${i}].tax_amount`) : [])], ok,
        `${label}の合計 ${yen(s)} ${ok ? "＝" : "≠"} ${rate}%対象額（${kind}）${yen(b)}` + (ok ? "" : `（差 ${signed(s - b)}円）`),
        { hint, suspects, candidates: cands }));
    }
  }

  // 5b. 合計が空欄 / 合計を確かめる数字がない
  if (total === null) {
    eqs.push(eq("total_missing", "合計が読み取れている", ["total"], false,
      "合計が空欄。レシートの支払金額を確かめてください", { level: "warn" }));
  } else if (!itemAmounts.some((a) => a !== null) && subtotal === null && !validLines.length
             && paid === null && !adjustments.length) {
    // 手書きの領収証など：合計のほかに数字がなく、どの検算もできない
    eqs.push(eq("total_unchecked", "合計を確かめられる", ["total"], false,
      `合計 ${yen(total)} のほかに数字がなく、検算できない。金額を目で確かめてください`, { level: "warn" }));
  }

  // 6. お預り − お釣り ＝ 合計
  const ch = change !== null ? change : 0;
  // お預り0円は現金以外の支払い。お預り−お釣りが合計より少ないのは、ポイント・金券などとの併用払い
  if (paid !== null && paid !== 0 && total !== null && paid - ch >= total) {
    const ok = paid - ch === total;
    eqs.push(eq("paid_change", "お預り − お釣り ＝ 合計",
      change !== null ? ["paid", "change", "total"] : ["paid", "total"], ok,
      `お預り ${yen(paid)} − お釣り ${yen(ch)} ＝ ${yen(paid - ch)} ${ok ? "＝" : "≠"} 合計 ${yen(total)}`));
  }

  // 7. 点数 ＝ 品目の数
  const count = num(r.item_count_printed);
  if (count !== null && items.length) {
    // 0円の行（セットの内訳・無料オプション）やレジ袋を点数に入れるかは店によって違うので、どの数え方でもよい
    const counts = [];
    for (const skipZero of [false, true]) {
      for (const skipBag of [false, true]) {
        let c = 0;
        items.forEach((it, j) => {
          const a = itemAmounts[j];
          if (a !== null && a < 0) return;
          if (skipZero && !a) return;  // 0円や金額のない行（セットの内訳など）
          if (skipBag && BAG_KEYWORDS.some((k) => String(it.name || "").includes(k))) return;
          const q = num(it.quantity);
          c += q && q > 0 ? q : 1;
        });
        counts.push(c);
      }
    }
    let n = counts[0];
    const ok = counts.includes(count);
    if (ok) n = count;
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
      let hit = NON_REDUCED_KEYWORDS.find((k) => name.includes(k));
      if (hit && REDUCED_OK_WORDS.some((x) => name.includes(x))) hit = undefined;  // みりん風調味料・ノンアルコールなどは食品（8%）
      if (hit) eqs.push(eq(`rate_name_${i}`, "軽減税率の対象として自然か",
        [`items[${i}].reduced_rate_mark`, `items[${i}].name`], false,
        `「${name}」に※印（8%）が付いている。「${hit}」は通常10%`,
        { level: "warn", hint: "※印の読み過ぎ、または品目名の読み間違いの可能性" }));
    }
  });

  // 10. 登録番号の形式
  const reg = String(r.registration_number || "").replace(/[\s\-\u200b-\u200d\ufeff]/g, "").toUpperCase();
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

  // ---------- 12. 二次読取（別のモデルの読み取りとの違い） ----------
  if (second) eqs.push(...compareReadings(r, second));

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
