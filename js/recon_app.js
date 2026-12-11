// 入金消込（試作）の画面
import { buildReconJournal, checkReconciliation, decodeBytes, FEE_ACCOUNTS, parseDeposits, parseInvoices, reconJournalCsv } from "./recon.js";
import { reconcile } from "./recon_ai.js";
import { DEFAULT_MODEL } from "./schema.js";
import * as db from "./db.js";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const yen = (n) => (n === null || n === undefined ? "—" : "¥" + Number(n).toLocaleString("en-US"));
const md = (iso) => (iso ? `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}` : "");
const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

const KIND = { exact: "請求どおり", fee_deducted: "手数料を差し引き", combined: "まとめて入金", partial: "一部入金", other: "その他" };
const LV = { ok: "そのまま確定できる", warn: "要確認", ng: "要確認" };

const state = { deposits: [], invoices: [], sample: false, result: null, checked: null, confirmed: new Set(),
                feeAccount: db.getSetting("reconFee", "支払手数料"), today: todayISO(), meta: null };

function toast(msg, err = false, ms = 3500) {
  const t = $("#toast"); t.textContent = msg; t.className = "toast" + (err ? " err" : ""); t.hidden = false;
  clearTimeout(toast.timer); toast.timer = setTimeout(() => (t.hidden = true), ms);
}
const loading = (on, text = "照合中…", sub = "") => { $("#loadingText").textContent = text; $("#loadingSub").textContent = sub; $("#loading").hidden = !on; };

// ---------------------------------------------------------------- データの読み込み
async function readFile(input) {
  const f = input.files && input.files[0];
  input.value = "";
  if (!f) return null;
  return decodeBytes(await f.arrayBuffer());
}

function setDeposits(text, sample = false) {
  const r = parseDeposits(text);
  if (r.errors.length) { toast("入金明細：" + r.errors.join("、"), true, 6000); return; }
  state.deposits = r.items; state.sample = sample; if (!sample) state.today = todayISO(); resetResult(); renderData();
}
function setInvoices(text, sample = false) {
  const r = parseInvoices(text);
  if (r.errors.length && !r.items.length) { toast("請求書：" + r.errors.join("、"), true, 6000); return; }
  if (r.errors.length) toast("請求書：" + r.errors.join("、"), true, 6000);
  state.invoices = r.items; state.sample = sample; if (!sample) state.today = todayISO(); resetResult(); renderData();
}
function resetResult() { state.result = null; state.checked = null; state.confirmed = new Set(); state.meta = null; $("#results").innerHTML = ""; $("#runInfo").textContent = ""; }

function renderData() {
  const nd = state.deposits.length, ni = state.invoices.length;
  const sd = state.deposits.reduce((s, d) => s + d.amount, 0), si = state.invoices.reduce((s, v) => s + v.amount, 0);
  $("#depState").textContent = nd ? `${nd}件・合計 ${yen(sd)}` : "まだ読み込んでいません";
  $("#invState").textContent = ni ? `${ni}件・合計 ${yen(si)}` : "まだ読み込んでいません";
  const key = apiKey();
  $("#runBtn").disabled = !(nd && ni && key);
  $("#keyNote").hidden = !!key;
  $("#recordedBtn").hidden = !(state.sample && nd && ni);
  $("#preview").innerHTML = (nd ? `<details class="pv"><summary>入金明細を見る</summary><table>${state.deposits.map((d) =>
    `<tr><td class="id">${esc(d.id)}</td><td>${esc(md(d.date))}</td><td>${esc(d.payer)}</td><td class="n">${yen(d.amount)}</td></tr>`).join("")}</table></details>` : "")
    + (ni ? `<details class="pv"><summary>請求書を見る</summary><table>${state.invoices.map((v) =>
    `<tr><td class="id">${esc(v.id)}</td><td>${esc(v.customer)}${v.kana ? `<br><span class="muted">${esc(v.kana)}</span>` : ""}</td><td>${esc(md(v.date))}</td><td class="n">${yen(v.amount)}</td></tr>`).join("")}</table></details>` : "");
}

async function loadSample() {
  try {
    const [d, v] = await Promise.all([fetch("samples/recon_deposits.csv").then((r) => r.text()), fetch("samples/recon_invoices.csv").then((r) => r.text())]);
    setDeposits(d, true); setInvoices(v, true);
    state.today = "2026-12-01";
    toast("サンプルを読み込みました（会社名・人名はすべて架空です）");
  } catch { toast("サンプルを読み込めませんでした", true); }
}

// ---------------------------------------------------------------- 照合
async function run() {
  const key = apiKey();
  if (!key) { toast("APIキーを設定してください", true); return; }
  const model = db.getSetting("model", DEFAULT_MODEL);
  loading(true, "AIが照合しています…", `入金 ${state.deposits.length}件 × 請求書 ${state.invoices.length}件`);
  try {
    const r = await reconcile(state.deposits, state.invoices, key, model);
    show(r.result, { model: r.model, seconds: r.seconds, recorded: false });
  } catch (e) {
    toast(e.message || String(e), true, 8000);
  } finally { loading(false); }
}

async function showRecorded() {
  try {
    const r = await (await fetch("samples/recon_demo_result.json")).json();
    show(r.result, { model: r.model, seconds: r.seconds, recorded: true, date: r.date });
  } catch { toast("記録済みの結果を読み込めませんでした", true); }
}

function show(result, meta) {
  state.result = result; state.meta = meta; state.confirmed = new Set();
  state.checked = checkReconciliation(state.deposits, state.invoices, result, state.today);
  $("#runInfo").textContent = meta.recorded
    ? `記録済みの結果（${meta.model}${meta.date ? "・" + meta.date : ""}）を表示しています。検算はいま、この端末で行っています。`
    : `${meta.model}・${meta.seconds}秒`;
  renderResults();
  $("#results").scrollIntoView({ behavior: "smooth" });
}

// ---------------------------------------------------------------- 結果
function matchCard(m) {
  const done = state.confirmed.has(m.index);
  const depLines = m.deposits.map((d) => `<div class="ln dep"><span class="l">${esc(md(d.date))} ${esc(d.payer)}</span><span class="a">${yen(d.amount)}</span></div>`).join("");
  const invLines = m.invoices.map((v) => `<div class="ln"><span class="l">${esc(v.id)} ${esc(v.customer)} <span class="sm">${esc(md(v.date))}請求</span></span><span class="a">${yen(v.amount)}</span></div>`).join("");
  const order = { ng: 0, warn: 1, ok: 2 };
  const checks = [...m.checks].sort((a, b) => order[a.level] - order[b.level]).map((c) =>
    `<div class="chk ${c.level}"><span class="ct">${esc(c.title)}</span><span class="cd">${esc(c.detail)}</span></div>`).join("");
  const pill = done ? `<span class="pill done">確定</span>` : `<span class="pill ${m.level}">${LV[m.level]}</span>`;
  const btn = done ? `<button class="btn on" data-undo="${m.index}">確定済み（取り消す）</button>`
    : `<button class="btn" data-ok="${m.index}">${m.level === "ok" ? "確定する" : "確認したので確定する"}</button>`;
  return `<div class="mcard lv-${m.level}${done ? " done" : ""}">
    <div class="mhead">${pill}<span class="kind">${esc(KIND[m.ai.kind] || m.ai.kind)}${m.ai.confidence === "low" ? "・AIの自信：低" : ""}</span></div>
    <div class="flow">${depLines}<div class="arrow">↓ 消込</div>${invLines}</div>
    <div class="aiwhy"><b>AI</b>　${esc(m.ai.reason || "（説明なし）")}</div>
    ${checks}
    <div class="mact">${btn}</div>
  </div>`;
}

function renderResults() {
  const c = state.checked;
  if (!c) return;
  const ms = [...c.matches].sort((a, b) => ({ ng: 0, warn: 1, ok: 2 }[a.level] - { ng: 0, warn: 1, ok: 2 }[b.level]) || a.index - b.index);
  const okLeft = c.matches.filter((m) => m.level === "ok" && !state.confirmed.has(m.index)).length;
  let h = `<h2>3. 結果</h2>
    <div class="tally">
      <div class="t-ok"><b>${c.counts.ok}</b><span>そのまま確定<br>できる</span></div>
      <div class="t-rv"><b>${c.counts.review}</b><span>要確認</span></div>
      <div><b>${c.counts.unmatched}</b><span>どの請求とも<br>合わない入金</span></div>
      <div><b>${c.counts.open}</b><span>未回収の<br>請求書</span></div>
    </div>
    <button class="btn block" id="confirmAll" ${okLeft ? "" : "disabled"}>検算がすべて合った ${okLeft}件 をまとめて確定</button>
    <div class="sec-h" style="margin:10px 2px 6px;font-size:13px;color:var(--sub);font-weight:600">照合（${c.matches.length}件）</div>
    ${ms.map(matchCard).join("")}`;
  if (c.unmatched.length) {
    h += `<h2>どの請求とも合わない入金（${c.unmatched.length}件）</h2>` + c.unmatched.map((u) => `<div class="ucard">
      <div class="ln"><span style="font-family:ui-monospace,Menlo,monospace">${esc(md(u.deposit.date))} ${esc(u.deposit.payer)}</span><span class="a">${yen(u.deposit.amount)}</span></div>
      <div class="aiwhy"><b>AI</b>　${esc(u.reason || "（説明なし）")}${u.suggestion ? `<br>→ ${esc(u.suggestion)}` : ""}</div></div>`).join("");
  }
  if (c.open.length) {
    h += `<h2>未回収の請求書（${c.open.length}件）</h2>` + c.open.map((o) => `<div class="ocard"><div class="ln">
      <span>${esc(o.invoice.id)} ${esc(o.invoice.customer)}${o.partial ? `<span class="tag">一部入金の残り</span>` : ""}${o.overdue ? `<span class="tag red">期日超過</span>` : ""}</span>
      <span class="a">${yen(o.partial ? o.remaining : o.invoice.amount)}</span></div>
      <div class="muted">期日 ${esc(o.invoice.due || "—")}</div></div>`).join("");
  }
  h += journalHtml();
  h += `<p class="note">AIの照合は提案です。「要確認」は、通帳・請求書の控え・取引先への確認などで判断してから確定してください。${state.sample ? "サンプルの会社名・人名・金額はすべて架空です。" : ""}</p>`;
  $("#results").innerHTML = h;
  $$("#results [data-ok]").forEach((b) => (b.onclick = () => { state.confirmed.add(+b.dataset.ok); renderResults(); }));
  $$("#results [data-undo]").forEach((b) => (b.onclick = () => { state.confirmed.delete(+b.dataset.undo); renderResults(); }));
  const ca = $("#confirmAll");
  if (ca) ca.onclick = () => { c.matches.filter((m) => m.level === "ok").forEach((m) => state.confirmed.add(m.index)); renderResults(); };
  const fs = $("#feeAcc");
  if (fs) fs.onchange = (e) => { state.feeAccount = e.target.value; db.setSetting("reconFee", e.target.value); renderResults(); };
  const ex = $("#exportRecon");
  if (ex) ex.onclick = exportCsv;
}

function confirmedEntries() {
  return state.checked.matches.filter((m) => state.confirmed.has(m.index))
    .map((m, i) => ({ id: `R${String(i + 1).padStart(3, "0")}`, journal: buildReconJournal(m, state.feeAccount) }));
}

function journalHtml() {
  const es = confirmedEntries();
  const opts = FEE_ACCOUNTS.map((a) => `<option ${a === state.feeAccount ? "selected" : ""}>${a}</option>`).join("");
  let h = `<h2>4. 仕訳（確定した ${es.length}件）</h2>
    <div class="card"><div class="field" style="grid-template-columns:auto 1fr"><label>差し引かれた振込手数料の科目</label><select id="feeAcc">${opts}</select></div>
    <div class="note" style="margin:6px 0 0">インボイス制度では、先方が差し引いた振込手数料を「売上値引」として処理する方法があり、税込1万円未満なら返還インボイスの交付は不要です。「支払手数料」とする場合の扱いは、顧問の税理士に確認してください。</div></div>`;
  if (!es.length) return h + `<div class="muted center">照合を確定すると、ここに仕訳が出ます。</div>`;
  h += es.map(({ id, journal: j }) => {
    const n = Math.max(j.debit.length, j.credit.length);
    let rows = "";
    for (let i = 0; i < n; i++) {
      const d = j.debit[i], c = j.credit[i];
      rows += `<tr><td>${d ? esc(d.account) : ""}</td><td class="n">${d ? yen(d.amount) : ""}</td><td>${c ? esc(c.account) + (c.sub ? `<br><span class="muted">${esc(c.sub)}</span>` : "") : ""}</td><td class="n">${c ? yen(c.amount) : ""}</td></tr>`;
    }
    return `<div class="jv"><div class="jh">${esc(id)}・${esc(j.date || "")}・${esc(j.memo)}${j.balanced ? "" : " <b style='color:var(--red)'>貸借が合いません</b>"}</div>
      <table><tr class="muted"><td>借方</td><td></td><td>貸方</td><td></td></tr>${rows}</table></div>`;
  }).join("");
  return h + `<button class="btn primary block" id="exportRecon">仕訳を CSV で書き出す</button>`;
}

// パソコン版の中では、キーはアプリ側が持っている
if (globalThis.RC_PC) {      // パソコン版の中：戻る先はパソコン版の画面。幅も広く使う
  document.querySelectorAll("a.back").forEach((x) => { x.href = "/"; });
  document.documentElement.classList.add("pc");
}
const apiKey = () => (globalThis.RC_PC ? "pc" : db.getSetting("apiKey"));

async function exportCsv() {
  const es = confirmedEntries();
  if (!es.length) { toast("確定した照合がありません", true); return; }
  const text = reconJournalCsv(es);
  const name = `nyukin_${todayISO().replace(/-/g, "")}.csv`;
  if (window.pywebview && window.pywebview.api && window.pywebview.api.save_text) {   // パソコン版の窓：保存先を選ぶ
    const r = await window.pywebview.api.save_text(name, text);
    if (r.ok) toast("保存しました: " + r.path); else if (!r.cancelled) toast(r.error || "保存できませんでした", true);
    return;
  }
  const blob = new Blob([text], { type: "text/csv" });
  const file = new File([blob], name, { type: "text/csv" });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: name }); return; }
  } catch (e) { if (e.name === "AbortError") return; }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

// ---------------------------------------------------------------- 起動
$("#depFile").onchange = async (e) => { const t = await readFile(e.target); if (t !== null) setDeposits(t); };
$("#invFile").onchange = async (e) => { const t = await readFile(e.target); if (t !== null) setInvoices(t); };
$("#sampleBtn").onclick = loadSample;
$("#runBtn").onclick = run;
$("#recordedBtn").onclick = showRecorded;
renderData();
