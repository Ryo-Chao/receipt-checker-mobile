// 領収書検算ツール（スマホ版）
import { runChecks, todayISO } from "./checks.js";
import { buildJournal, CREDIT_ACCOUNTS, DEFAULT_ACCOUNTS, defaultCreditAccount, ruleAccount, toGenericCsv, toModeCsv, VIEW_FIELDS } from "./journal.js";
import { DEFAULT_MODEL, HOSTED, hosted, looksEmpty, normalize, readReceipt, suggestAccounts } from "./reader.js";
import * as db from "./db.js";
import * as cloud from "./cloud.js";

// 版：full＝展示用（自分の APIキー・モデルの選択・二次読取が使える）／trial＝体験版（キーなし・決まった枚数まで）
// index.html が体験版、full.html が展示用。体験版では、端末にキーが保存されていても使わない
const FULL = globalThis.RC_EDITION === "full";
const ownKey = () => (FULL ? db.getSetting("apiKey") || "" : "");

const VERSION = "0.8.8";
const DEMO_TODAY = "2026-12-08";
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const yenFmt = (n) => (n === null || n === undefined ? "" : "¥" + Number(n).toLocaleString("en-US"));
const clone = (o) => JSON.parse(JSON.stringify(o));

let current = null;   // 表示中の領収書
let demos = [];
let homeUrls = [];
let saveTimer = null;
let prepared = { csv: null, csvCount: 0, json: null };

// ---------------------------------------------------------------- 画面の切り替え
function showView(name, push = true) {
  for (const v of ["home", "detail", "settings"]) $("#" + v).hidden = v !== name;
  window.scrollTo(0, 0);
  if (push && name !== "home") history.pushState({ view: name }, "");
}
window.addEventListener("popstate", () => { showView("home", false); renderHome(); });
const goHome = () => { if (history.state && history.state.view) history.back(); else { showView("home", false); renderHome(); } };

function toast(msg, err = false, ms = 3500) {
  const t = $("#toast");
  t.textContent = msg; t.className = "toast" + (err ? " err" : ""); t.hidden = false;
  clearTimeout(t._h); t._h = setTimeout(() => (t.hidden = true), ms);
}
function loading(text, sub = "") { $("#loadingText").textContent = text; $("#loadingSub").textContent = sub; $("#loading").hidden = false; }
const hideLoading = () => ($("#loading").hidden = true);

function showHomeError(title, detail = "") {
  $("#homeError").innerHTML = `<div class="err-card"><b>${esc(title)}</b>${detail ? `<div style="margin-top:4px">${esc(detail)}</div>` : ""}
    <button class="link" id="errClose">閉じる</button></div>`;
  $("#errClose").onclick = () => ($("#homeError").innerHTML = "");
}

// ---------------------------------------------------------------- ホーム
async function renderHome() {
  renderUsage();
  prepareExport().catch(() => {});
  const standalone = window.navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;
  $("#installTip").hidden = standalone || !/iPhone|iPad/.test(navigator.userAgent) || db.getSetting("hideTip") === "1";

  homeUrls.forEach((u) => URL.revokeObjectURL(u));
  homeUrls = [];
  let recs = [];
  try { recs = await db.listRecords(); } catch (e) { showHomeError("保存データを読めませんでした", String(e)); }
  const el = $("#history");
  const ids = new Set(recs.map((r) => r.id));
  picked = new Set([...picked].filter((id) => ids.has(id)));
  $("#histTools").hidden = !recs.length;
  if (!recs.length) { el.innerHTML = `<div class="muted center">まだありません。「撮影する」から始めましょう。</div>`; renderPickBar(); return; }
  homeRows = recs.map((r) => ({ id: r.id, gold: !!r.gold, ...recState(r) }));
  const shown = recs.filter((r, i) => histMatch(homeRows[i]));
  // 月ごとにまとめる（領収書の日付の月。日付がなければ読み取った月）。新しい月が上
  const monthOf = (r) => ((r.receipt || {}).date || r.created || "").slice(0, 7);
  shown.sort((a, b) => (((b.receipt || {}).date || "") + b.id).localeCompare(((a.receipt || {}).date || "") + a.id));
  const months = [...new Set(shown.map(monthOf))];
  if (!monthOpen.size && months.length) monthOpen.add(months[0]);            // はじめは一番新しい月だけ開く
  const item = (r) => {
    const st = homeRows.find((x) => x.id === r.id);
    const url = r.image ? URL.createObjectURL(r.image) : "";
    if (url) homeUrls.push(url);
    const rc = r.receipt || {};
    return `<button class="hist ${picking ? "picking" : ""} ${picked.has(r.id) ? "picked" : ""}" data-id="${esc(r.id)}">
      ${picking ? `<span class="pick">${picked.has(r.id) ? "✓" : ""}</span>` : ""}
      ${url ? `<img src="${url}" alt="">` : ""}
      <div class="grow"><div class="t">${esc(rc.store_name || "（店名なし）")}</div>
        <div class="s">${esc(rc.date || "")} ${yenFmt(rc.total)}
          ${st.nFail ? `<span class="badge bad">要確認 ${st.nFail}</span>` : st.nWarn ? `<span class="badge warn">注意 ${st.nWarn}</span>` : `<span class="badge good">一致</span>`}
          ${st.noAcc && !r.gold ? `<span class="badge warn">科目未設定</span>` : ""}
          ${r.gold ? `<span class="badge good">確定済</span>` : ""}</div></div></button>`;
  };
  el.innerHTML = months.map((m) => {
    const rs = shown.filter((r) => monthOf(r) === m);
    const sum = rs.reduce((a, r) => a + (Number((r.receipt || {}).total) || 0), 0);
    const open = rs.filter((r) => !r.gold).length;
    const label = /^\d{4}-\d{2}$/.test(m) ? `${m.slice(0, 4)}年${Number(m.slice(5))}月` : "日付なし";
    return `<details class="month" data-m="${esc(m)}" ${monthOpen.has(m) ? "open" : ""}>
      <summary><b>${label}</b><span class="msum">${rs.length}件・${yenFmt(sum)}${open ? `・未確定 ${open}` : ""}</span>
        ${picking ? `<button class="link mpick" data-m="${esc(m)}">この月を選ぶ</button>` : ""}</summary>
      ${rs.map(item).join("")}</details>`;
  }).join("") || `<div class="muted center">この条件の領収書はありません</div>`;
  $$("details.month", el).forEach((d) => d.addEventListener("toggle", () => { d.open ? monthOpen.add(d.dataset.m) : monthOpen.delete(d.dataset.m); }));
  $$(".mpick", el).forEach((b) => (b.onclick = (e) => {
    e.preventDefault(); e.stopPropagation();
    const rs = shown.filter((r) => monthOf(r) === b.dataset.m), all = rs.every((r) => picked.has(r.id));
    rs.forEach((r) => (all ? picked.delete(r.id) : picked.add(r.id)));
    monthOpen.add(b.dataset.m); renderHome();
  }));
  $$(".hist", el).forEach((b) => (b.onclick = async () => {
    if (picking) { const id = b.dataset.id; picked.has(id) ? picked.delete(id) : picked.add(id); return renderHome(); }
    openRecord(await db.getRecord(b.dataset.id));
  }));
  const nOpen = homeRows.filter((x) => !x.gold).length, nTodo = homeRows.filter((x) => !x.gold && needsLook(x)).length;
  $("#histCount").textContent = `${recs.length}件・未確定 ${nOpen}件`;
  const rb = $("#reviewBtn");
  rb.hidden = !nOpen || picking;
  rb.textContent = nTodo ? `要確認の ${nTodo}件を確認する` : `検算が合っている ${nOpen}件をまとめて確定`;
  renderPickBar();
}

// ---- 履歴：絞りこみ・複数選んでまとめて操作 ----
let picking = false, picked = new Set(), histFilter = "", homeRows = [];
const monthOpen = new Set();       // 開いている月
function recState(r) {
  const rc = r.receipt || {};
  const ck = runChecks(rc, undefined, (r.second && r.second.receipt) || null);
  const items = rc.items || [];
  const nFail = ck.equations.filter((e) => !e.ok && e.level !== "info" && eqRelevant(e, viewMode(), customFields())).length;   // 表示モードで使う欄の不一致だけ
  return { nFail, nWarn: ck.n_warn || 0, noAcc: !items.length || items.some((it) => !it.account) };
}
const histMatch = (h) => !histFilter || (histFilter === "done" ? h.gold : histFilter === "open" ? !h.gold : !h.gold && (h.nFail || h.nWarn || h.noAcc));
function renderPickBar() {
  $("#pickToggle").textContent = picking ? "選ぶのをやめる" : "選んでまとめて操作";
  $$("#histFilter button").forEach((b) => b.classList.toggle("on", b.dataset.f === histFilter));
  const bar = $("#pickBar");
  bar.hidden = !picking;
  $("#pickCount").textContent = picked.size ? `${picked.size}件を選択中` : "領収書をタップして選んでください";
  $$("#pickBar button[data-need]").forEach((b) => (b.disabled = !picked.size));
}
async function pickedRecs() { return (await Promise.all([...picked].map((id) => db.getRecord(id)))).filter(Boolean); }
async function batchConfirm() {
  let done = 0; const skip = [];
  for (const r of await pickedRecs()) {
    if (r.gold) continue;
    const st = recState(r);
    if (st.nFail || st.nWarn || st.noAcc || r.receipt.total == null || r.receipt.total === "") { skip.push(r.id); continue; }
    Object.assign(r, { gold: true, gold_receipt: clone(r.receipt), confirmed: new Date().toISOString() });
    await db.putRecord(r); done++;
  }
  syncSoon();
  if (skip.length && confirm(`${done}件を確定しました。\n要確認・注意があるか、勘定科目が空いている ${skip.length}件は確定していません。\n\nこれらを1枚ずつ開いて確かめますか？`)) {
    picking = false; picked.clear(); return startReview(skip);
  }
  if (!skip.length) toast(`${done}件を確定しました`);
  picked.clear(); renderHome();
}
async function batchSuggest() {
  const todo = (await pickedRecs()).filter((r) => !r.gold && (r.receipt.items || []).some((it) => !it.account));
  if (!todo.length) return toast("勘定科目が空いている（未確定の）領収書はありません");
  let n = 0;
  for (const r of todo) {
    loading(`AIが勘定科目を提案中…（${++n}/${todo.length}）`, "");
    const filled = clone(r.receipt);
    const { res, source } = await suggestFor(filled);
    (r.receipt.items || []).forEach((it, i) => { if (it.account) Object.assign(filled.items[i], { account: it.account }); });   // 人が選んだ科目は変えない
    Object.assign(r, { receipt: filled, accounts_ai: { ...res, source }, edited: new Date().toISOString() });
    await db.putRecord(r);
  }
  hideLoading(); syncSoon();
  toast(`${todo.length}件に勘定科目を入れました。確かめてから「まとめて確定」してください`, false, 5000);
  renderHome();
}
async function batchDelete() {
  if (!confirm(`選んだ ${picked.size}件を削除します。パソコン版とつないでいる場合は、パソコン版からも消えます。よろしいですか？`)) return;
  for (const id of picked) await db.deleteRecord(id);
  syncSoon(); toast(`${picked.size}件を削除しました`); picked.clear(); renderHome();
}
async function batchExport() {
  const recs = (await pickedRecs()).filter((r) => r.gold);
  if (!recs.length) return toast("選んだ中に、確定した領収書がありません", true);
  const gold = recs.map((r) => ({ id: r.id, receipt: r.gold_receipt || r.receipt, journal: buildJournal(r.gold_receipt || r.receipt, r.credit_account || null) }))
    .sort((a, b) => ((a.journal.date || "") + a.id < (b.journal.date || "") + b.id ? -1 : 1));
  shareFile(`journal_${stamp()}.csv`, modeCsv(gold), "text/csv");
}

// ---- 1枚ずつ確かめる流れ：確定したら、次の未確定の領収書へ ----
let reviewQueue = [];
async function startReview(ids) {
  reviewQueue = ids.slice();
  toast(`${ids.length}件を1枚ずつ開きます。直したら「確定して次へ」`, false, 5000);
  openRecord(await db.getRecord(reviewQueue[0]));
}
async function nextOpenId(afterId) {
  const recs = await db.listRecords();
  if (reviewQueue.length) {
    const i = reviewQueue.indexOf(afterId);
    const rest = reviewQueue.slice(i + 1).filter((id) => { const r = recs.find((x) => x.id === id); return r && !r.gold; });
    if (rest.length) return rest[0];
    reviewQueue = []; return null;
  }
  // 人が見るのは「要確認」（合わない・注意・科目が空いている）ものだけ。合っているものは、最後にまとめて確定する
  const rows = recs.map((r) => ({ id: r.id, gold: !!r.gold, ...recState(r) }));
  const i = rows.findIndex((r) => r.id === afterId);
  const next = rows.slice(i + 1).concat(rows.slice(0, Math.max(i, 0))).find((r) => !r.gold && r.id !== afterId && needsLook(r));
  return next ? next.id : null;
}
const needsLook = (h) => !!(h.nFail || h.nWarn || h.noAcc);
// 要確認がもうないとき：検算が合っている未確定のものを、まとめて確定するか聞く
async function offerConfirmRest() {
  const recs = await db.listRecords();
  const ok = recs.filter((r) => !r.gold && !needsLook(recState(r)) && r.receipt.total != null && r.receipt.total !== "");
  if (!ok.length) { toast("確定しました。未確定の領収書はもうありません", false, 4000); return; }
  if (!confirm(`要確認の領収書はもうありません。\n検算が合っている残りの ${ok.length}件を、まとめて確定しますか？`)) { toast(`確定しました（検算が合っている ${ok.length}件は未確定のまま）`, false, 4000); return; }
  for (const r of ok) { Object.assign(r, { gold: true, gold_receipt: clone(r.receipt), confirmed: new Date().toISOString() }); await db.putRecord(r); }
  syncSoon();
  toast(`${ok.length}件をまとめて確定しました`, false, 4000);
}
// 要確認のものから順に1枚ずつ開く
async function reviewTodo() {
  const recs = await db.listRecords();
  const todo = recs.filter((r) => !r.gold && needsLook(recState(r))).map((r) => r.id);
  if (!todo.length) return offerConfirmRest().then(renderHome);
  reviewQueue = [];
  toast(`要確認の ${todo.length}件を1枚ずつ開きます。直したら「確定して次へ」`, false, 5000);
  openRecord(await db.getRecord(todo[0]));
}

// ---------------------------------------------------------------- 写真 → JPEG
async function toJpeg(file, maxEdge = 2576, quality = 0.9) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.round(img.naturalWidth * scale), h = Math.round(img.naturalHeight * scale);
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    c.getContext("2d").drawImage(img, 0, 0, w, h);
    const dataUrl = c.toDataURL("image/jpeg", quality);
    const blob = await (await fetch(dataUrl)).blob();
    return { b64: dataUrl.split(",")[1], blob };
  } catch {
    throw new Error(`「${file.name}」を画像として開けませんでした。JPEG の写真で試してください。`);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function newId() {
  const d = new Date(), p = (n, l = 2) => String(n).padStart(l, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
}

async function handleFiles(fileList) {
  const files = [...fileList].filter((f) => (f.type || "").startsWith("image/") || /\.(heic|heif|jpe?g|png)$/i.test(f.name));
  if (!files.length) return;
  const key = ownKey() || HOSTED;                         // 自分のキーがなければ、体験版（サーバーの中継）
  // 体験版（自分のキーなし）は、評価に使った標準のモデルで1回だけ読む。モデルと二次読取を選べるのは、自分のキーのときだけ
  const model = key === HOSTED ? DEFAULT_MODEL : db.getSetting("model", DEFAULT_MODEL);
  const secondModel = key === HOSTED ? "" : db.getSetting("secondModel", "");
  let last = null, done = 0;
  const rejected = [], errors = [];                       // 領収書ではない写真・読めなかった写真（最後にまとめて赤く見せる）
  $("#homeError").innerHTML = "";
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const n = files.length > 1 ? `（${i + 1}/${files.length}）` : "";
    try {
      loading(`写真を準備中…${n}`);
      const { b64, blob } = await toJpeg(f);
      loading(`AIが読み取り中…${n}`, secondModel ? "別のモデルでも同時に読んでいます（10〜40秒ほど）" : "10〜30秒ほどかかります");
      // 二次読取：別のモデルでも同時に読む（失敗しても、ふつうの読み取り結果は使う）
      const p2 = secondModel ? readReceipt(b64, key, secondModel).then((r) => ({ model: r.model, seconds: r.seconds, usage: r.usage, receipt: r.receipt }),
                                                                       (e) => ({ model: secondModel, error: e.message || String(e) })) : null;
      const res = await readReceipt(b64, key, model);
      const second = p2 ? await p2 : null;
      if (looksEmpty(res.receipt)) {                  // 領収書ではない写真：記録を作らず、写真を赤く囲んで知らせる
        refreshUsage();
        rejected.push({ name: f.name, url: URL.createObjectURL(blob) });
        continue;
      }
      const rec = {
        id: newId(), created: new Date().toISOString(), source_name: f.name, model: res.model, seconds: res.seconds,
        usage: res.usage, image: blob, receipt_ai: res.receipt, receipt: clone(res.receipt), gold: false,
        gold_receipt: null, credit_account: null, accounts_ai: null, second,
      };
      // 勘定科目も続けて提案しておく（何枚もまとめて読んだとき、1枚ずつ開かなくても先に進めるように）。AIの読み取り結果（receipt_ai）は変えない
      if ((rec.receipt.items || []).length) {
        loading(`勘定科目を提案中…${n}`, "");
        const sug = await suggestFor(rec.receipt);
        rec.accounts_ai = { ...sug.res, source: sug.source };
      }
      await db.putRecord(rec);
      syncSoon();
      last = rec; done++;
      refreshUsage();
    } catch (e) {
      errors.push({ name: f.name, msg: e.message || String(e) });
    }
  }
  hideLoading();
  if (rejected.length || errors.length) showBadPhotos(rejected, errors, key === HOSTED);
  if (files.length === 1 && last) await openRecord(last);
  else {
    if (done) toast(`${done}件読み取りました` + (rejected.length ? `（領収書ではない写真が ${rejected.length}枚）` : ""), !!rejected.length);
    renderHome();
  }
}

// 領収書ではない写真は、写真そのものを赤く囲んで見せる（まちがえて選んだ写真に気づけるように）
function showBadPhotos(rejected, errors, hosted) {
  $("#homeError").innerHTML = `<div class="err-card">
    ${rejected.length ? `<b>領収書・レシートではない写真が ${rejected.length}枚ありました</b>
      <div style="margin-top:4px">金額・店名・日付が見つからなかったので、記録していません。写真をまちがえていないか確かめて、領収書の全体が写るように撮り直してください。${hosted ? "（体験版の1回分として数えられます）" : ""}</div>
      <div class="bad-photos">${rejected.map((r) => `<figure><img src="${r.url}" alt=""><figcaption>${esc(r.name)}</figcaption></figure>`).join("")}</div>` : ""}
    ${errors.length ? `<b>読み取れなかった写真が ${errors.length}枚あります</b>
      <ul style="margin:4px 0 0;padding-left:18px">${errors.map((e) => `<li>「${esc(e.name)}」：${esc(e.msg)}</li>`).join("")}</ul>` : ""}
    <button class="link" id="errClose">閉じる</button></div>`;
  $("#errClose").onclick = () => { rejected.forEach((r) => URL.revokeObjectURL(r.url)); $("#homeError").innerHTML = ""; };
}

// ---------------------------------------------------------------- 結果の表示
async function openRecord(rec, push = true) {
  if (!rec) return;
  if (current && current.image_url && !current.demo) URL.revokeObjectURL(current.image_url);
  current = {
    id: rec.id, demo: false, receipt: rec.receipt, gold: rec.gold, credit_account: rec.credit_account,
    image_url: rec.image ? URL.createObjectURL(rec.image) : "", model: rec.model, seconds: rec.seconds, second: rec.second || null,
  };
  showView("detail", push);
  renderDetail();
  const items = current.receipt.items || [];
  if (items.length && items.every((it) => !it.account)) suggest();
}

function openDemo(d) {
  current = { id: d.id, demo: true, receipt: clone(d.receipt), gold: false, credit_account: null, image_url: d.image_url, title: d.title };
  showView("detail");
  renderDetail();
  suggest();
}

const TOP = [["store_name", "店名"], ["date", "日付"], ["registration_number", "登録番号"], ["payment_method", "支払方法"]];
const TOP_MORE = [["weekday_printed", "曜日"], ["time", "時刻"]];
const MONEY = [["subtotal", "小計"], ["total", "合計"]];
const MONEY_MORE = [["paid", "お預り"], ["change", "お釣り"], ["item_count_printed", "点数"]];
// あまり見ない欄は折りたたむ（検算で引っかかったときは、自動で開く）
const more = (title, html) => `<details class="more"><summary>${title}</summary>${html}</details>`;

function fieldRow(label, path, value, num = false) {
  return `<div class="field"><label>${label}</label><input ${num ? 'class="num" inputmode="numeric" data-num="1"' : ""}
    data-path="${path}" value="${esc(value)}"></div>`;
}

function accountSelect(it, i) {
  const opts = [...DEFAULT_ACCOUNTS];
  if (it.account && !opts.includes(it.account)) opts.unshift(it.account);
  const low = it.account_conf === "low" && it.account === it.account_ai;
  return `<select class="acc ${low ? "low" : ""}" data-i="${i}" aria-label="勘定科目">
    <option value="" ${it.account ? "" : "selected"}>勘定科目（未設定）</option>
    ${opts.map((a) => `<option ${a === it.account ? "selected" : ""}>${esc(a)}</option>`).join("")}</select>`;
}

function renderDetail() {
  const r = current.receipt;
  $("#detailTitle").textContent = current.demo ? current.title || "デモ" : r.store_name || "読み取り結果";
  const items = r.items || [];
  bindDetail.keep = $("#photoScroll") && bindDetail.lastId === current.id ? $("#photoScroll").scrollTop : 0;   // 描き直しても、写真の見ていた位置を保つ
  bindDetail.lastId = current.id;
  $("#detailBody").innerHTML = `
    ${current.image_url ? `<div class="photo-pin ${db.getSetting("photoSmall", "") === "1" ? "small" : ""}" id="photoPin">
      <div class="photo-scroll" id="photoScroll"><img id="photo" src="${esc(current.image_url)}" alt="領収書の写真"></div>
      <div class="photo-cap"><span>写真は上下に動かせます・タップで全画面${current.demo ? "（デモ）" : ""}</span>
        <button class="link" id="photoSize">${db.getSetting("photoSmall", "") === "1" ? "大きく" : "小さく"}</button></div>
    </div>` : ""}
    <div id="summary"></div>
    <div id="findings"></div>
    <div class="legend"><span class="r">写真と見比べて</span><span class="a">合わない式にも出てくる</span><span class="g">検算で確認できた</span></div>

    ${modeBar()}
    ${simpleCard(r)}
    <div class="sec" data-group="basic"><div class="sec-h">基本情報</div><div class="card" style="padding:4px 12px">
      ${TOP.map(([k, l]) => `<div data-sec="${k}">${fieldRow(l, k, r[k])}</div>`).join("")}
      <div data-sec="time">${more("曜日・時刻", TOP_MORE.map(([k, l]) => fieldRow(l, k, r[k])).join(""))}</div></div></div>

    <div class="sec" data-sec="items"><div class="sec-h">品目 <button class="link" id="addItem" style="padding:0">＋ 行を追加</button></div>
      ${items.map((it, i) => `<div class="item" data-row="items[${i}]">
        <div class="r1"><input data-path="items[${i}].name" value="${esc(it.name)}" aria-label="品目名">
          <input class="num" inputmode="numeric" data-num="1" data-path="items[${i}].amount" value="${esc(it.amount)}" placeholder="金額" aria-label="金額">
          <button class="del" data-del="${i}" aria-label="この行を削除">×</button></div>
        <div class="r2">
          <input class="num" inputmode="numeric" data-num="1" data-path="items[${i}].quantity" value="${esc(it.quantity)}" placeholder="数量" aria-label="数量">
          <label class="mark"><input type="checkbox" data-path="items[${i}].reduced_rate_mark" ${it.reduced_rate_mark ? "checked" : ""}>※8%</label>
          ${accountSelect(it, i)}
        </div>
        ${it.account_reason ? `<div class="ai">${it.account_src === "rule" ? "推定" : "AI"}：${esc(it.account_ai)} — ${esc(it.account_reason)}${it.account_conf === "low" ? "（自信：低）" : ""}${(it.account_alts || []).length ? "／ほかの候補：" + it.account_alts.map(esc).join("、") : ""}${it.account && it.account !== it.account_ai ? `／人が「${esc(it.account)}」に変更` : ""}</div>` : ""}
      </div>`).join("") || `<div class="muted">品目が読み取れませんでした</div>`}
    </div>

    ${(r.adjustments || []).length ? `<div class="sec" data-sec="items"><div class="sec-h">値引・クーポン（小計のあと）</div><div class="card" style="padding:4px 12px">
      ${r.adjustments.map((a, i) => fieldRow(esc(a.name || "値引"), `adjustments[${i}].amount`, a.amount, true)).join("")}</div></div>` : ""}

    <div class="sec" data-group="money"><div class="sec-h">金額</div><div class="card" style="padding:4px 12px">
      <div data-sec="money">${MONEY.map(([k, l]) => fieldRow(l, k, r[k], true)).join("")}</div>
      <div data-sec="tender">${more("お預り・お釣り・点数・内税/外税", MONEY_MORE.map(([k, l]) => fieldRow(l, k, r[k], true)).join("") + `<div class="field"><label>内税/外税</label><select data-path="tax_mode">
        ${[["inclusive", "内税（税込）"], ["exclusive", "外税（税抜＋税）"], ["unknown", "不明"]].map(([v, t]) =>
          `<option value="${v}" ${r.tax_mode === v ? "selected" : ""}>${t}</option>`).join("")}</select></div>`)}</div>
    </div></div>

    <div class="sec" data-sec="tax"><div class="sec-h">税率ごとの内訳</div><div class="card" style="padding:4px 12px">
      ${(r.tax_lines || []).map((t, i) => fieldRow(`${esc(t.rate)}% 対象額`, `tax_lines[${i}].taxable_amount`, t.taxable_amount, true)
        + fieldRow(`${esc(t.rate)}% 税額`, `tax_lines[${i}].tax_amount`, t.tax_amount, true)).join("")
        || `<div class="muted" style="padding:8px 0">税率ごとの欄は読み取れませんでした</div>`}
    </div></div>

    <div class="sec" data-sec="journal"><div class="sec-h">仕訳</div>
      <div class="judge">勘定科目は検算できません。用途を知っている人が判断してください</div>
      <div class="card" id="journal"></div>
      <button class="btn block" id="suggestBtn">AIに勘定科目を提案させる</button>
    </div>
    ${current.demo ? "" : `<button class="btn danger block" id="deleteRec" style="margin-top:20px">この記録を削除</button>`}`;

  $("#actionBar").innerHTML = current.demo
    ? `<div class="muted" style="padding:6px 2px">デモは保存されません。数字を直すと、その場で検算し直します。</div>`
    : `<button class="btn primary" id="confirmBtn">${current.gold ? "確定済み（もう一度保存）" : "確定して次へ"}</button>`;

  bindDetail();
  recheck(false);
}

// 表示モードで使わない欄だけの不一致は、知らせない（提出する数字に関係しないため）。
// 金額（合計）はどのモードでも表示しているので、合計がからむ不一致は必ず知らせる
function pathSec(p) {
  if (/^(items|adjustments)\[/.test(p)) return "items";
  if (/^tax_lines/.test(p)) return "tax";
  if (p === "subtotal" || p === "total") return "money";
  if (["paid", "change", "item_count_printed", "tax_mode"].includes(p)) return "tender";
  if (p === "weekday_printed" || p === "time") return "time";
  return p;
}
function eqRelevant(e, mode, fields) {
  if (mode === "full") return true;
  const vis = new Set(mode === "custom" ? fields : []);
  return [...(e.fields || []), ...(e.suspects || [])].some((p) => p === "total" || vis.has(pathSec(p)));
}

// ---- 表示モード：簡易（費目と金額だけ）・会計（全部）・カスタム（選んだ欄） ----
const viewMode = () => db.getSetting("viewMode", "full");
function customFields() { try { return JSON.parse(db.getSetting("viewFields", "")) || VIEW_FIELDS.map(([k]) => k); } catch { return VIEW_FIELDS.map(([k]) => k); } }
function modeBar() {
  const m = viewMode();
  return `<div class="modebar" role="tablist">${[["simple", "簡易"], ["full", "会計"], ["custom", "カスタム"]].map(([k, l]) =>
    `<button data-mode="${k}" class="${m === k ? "on" : ""}">${l}</button>`).join("")}</div>
    ${m === "custom" ? `<details class="custompick"><summary>表示する欄を選ぶ</summary><div class="cp">${VIEW_FIELDS.map(([k, l]) =>
      `<label><input type="checkbox" data-field="${k}" ${customFields().includes(k) ? "checked" : ""}>${l}</label>`).join("")}</div></details>` : ""}
    <div id="hiddenWarn"></div>`;
}
function simpleCard(r) {
  if (viewMode() === "full") return "";
  const accs = [...new Set((r.items || []).map((it) => it.account || ""))];
  const one = accs.length === 1 ? accs[0] : null;
  const opts = [...DEFAULT_ACCOUNTS]; if (one && !opts.includes(one)) opts.unshift(one);
  return `<div class="card simple-card">
    <div class="field"><label>費目</label><select id="simpleAcc">
      ${one === null ? `<option value="__mixed" selected>品目ごとに分かれています</option>` : ""}
      <option value="" ${one === "" ? "selected" : ""}>（未設定）</option>
      ${opts.map((a) => `<option ${a === one ? "selected" : ""}>${esc(a)}</option>`).join("")}</select></div>
    ${fieldRow("金額（合計）", "total", r.total, true)}
    ${one === null ? `<div class="muted" style="font-size:12px;padding:2px 0 6px">選び直すと、全部の品目がその費目になります</div>` : ""}
  </div>`;
}
// 表示しない欄を隠す。隠した欄に赤い印があれば知らせる（見落としを作らない）
function applyView() {
  const body = $("#detailBody");
  if (!body) return;
  const m = viewMode(), all = bindDetail.showAll === current.id;
  const on = new Set(m === "full" || all ? VIEW_FIELDS.map(([k]) => k) : m === "custom" ? customFields() : []);
  $$("[data-sec]", body).forEach((el) => (el.hidden = !on.has(el.dataset.sec)));
  $$("[data-group]", body).forEach((g) => (g.hidden = !$$("[data-sec]", g).some((el) => !el.hidden)));
  $$(".legend", body).forEach((el) => (el.hidden = m === "simple" && !all));
  // 金額にからむ不一致のうち、あやしい欄が隠れているものを知らせる（上の「費目・金額」に見えている欄は除く）
  const shownPaths = new Set($$("[data-path]", body).filter((x) => !x.closest("[hidden]")).map((x) => x.dataset.path));
  const relevant = all ? [] : ((current.checks || {}).equations || []).filter((e) => !e.ok && e.level !== "info" && eqRelevant(e, m, customFields()));
  const flagged = [...new Set(relevant.flatMap((e) => (e.suspects.length ? e.suspects : e.fields)).filter((p) => !shownPaths.has(p))
    .map((p) => (VIEW_FIELDS.find(([k]) => k === pathSec(p)) || [0, ""])[1]).filter(Boolean))];
  const w = $("#hiddenWarn");
  if (w) {
    w.innerHTML = flagged.length ? `<div class="hidden-warn">表示していない欄（${flagged.map(esc).join("・")}）に赤い印があります <button class="link" id="showAllBtn">すべて表示する</button></div>` : "";
    if ($("#showAllBtn")) $("#showAllBtn").onclick = () => { bindDetail.showAll = current.id; applyView(); };
  }
}

function bindDetail() {
  const body = $("#detailBody");
  $$(".modebar button", body).forEach((b) => (b.onclick = () => { db.setSetting("viewMode", b.dataset.mode); prepareExport().catch(() => {}); renderDetail(); }));
  $$(".custompick input", body).forEach((c) => (c.onchange = () => {
    db.setSetting("viewFields", JSON.stringify($$(".custompick input:checked", body).map((x) => x.dataset.field))); applyView(); prepareExport().catch(() => {});
  }));
  if ($("#simpleAcc")) $("#simpleAcc").onchange = (e) => {
    const v = e.target.value; if (v === "__mixed") return;
    (current.receipt.items || []).forEach((it) => (it.account = v));
    renderDetail(); recheck();
  };
  const photo = $("#photo");
  if (photo) photo.onclick = () => openViewer(current.image_url);
  if ($("#photoScroll")) $("#photoScroll").scrollTop = bindDetail.keep || 0;
  const bar = $("#detail .bar");
  if (bar && bar.offsetHeight) document.documentElement.style.setProperty("--bar-h", bar.offsetHeight + "px");
  if ($("#photoSize")) $("#photoSize").onclick = () => {
    const small = !$("#photoPin").classList.contains("small");
    $("#photoPin").classList.toggle("small", small); db.setSetting("photoSmall", small ? "1" : "");
    $("#photoSize").textContent = small ? "大きく" : "小さく";
  };
  $$("[data-path]", body).forEach((inp) => {
    const ev = inp.type === "checkbox" || inp.tagName === "SELECT" ? "change" : "input";
    inp.addEventListener(ev, () => { setPath(current.receipt, inp.dataset.path, readInput(inp)); edited(); });
  });
  $$("select.acc", body).forEach((sel) => (sel.onchange = () => {
    current.receipt.items[+sel.dataset.i].account = sel.value || null;
    edited(); renderDetail();
  }));
  $$("[data-del]", body).forEach((b) => (b.onclick = () => {
    current.receipt.items.splice(+b.dataset.del, 1); edited(); renderDetail();
  }));
  $("#addItem").onclick = () => {
    current.receipt.items.push({ name: "", amount: null, quantity: null, reduced_rate_mark: false });
    edited(); renderDetail();
  };
  $("#suggestBtn").onclick = () => suggest();
  const del = $("#deleteRec");
  if (del) del.onclick = async () => {
    if (!confirm("この記録を削除しますか？（元に戻せません）")) return;
    await db.deleteRecord(current.id); syncSoon(); toast("削除しました"); goHome();
  };
  const cb = $("#confirmBtn");
  if (cb) cb.onclick = async () => {
    if (current.receipt.total === null || current.receipt.total === undefined || current.receipt.total === "") { toast("合計が空欄です。金額を入れてから確定してください。", true, 5000); return; }
    const rec = await db.getRecord(current.id);
    Object.assign(rec, { receipt: clone(current.receipt), gold: true, gold_receipt: clone(current.receipt),
      credit_account: current.credit_account || null, confirmed: new Date().toISOString() });
    await db.putRecord(rec);
    syncSoon();
    current.gold = true;
    const nid = await nextOpenId(current.id);
    if (nid) { toast("確定しました。次の要確認の領収書を開きます"); openRecord(await db.getRecord(nid), false); }
    else { await offerConfirmRest(); goHome(); }
  };
}

function readInput(inp) {
  if (inp.type === "checkbox") return inp.checked;
  const v = inp.value.trim();
  if (inp.dataset.num) {
    const n = v.replace(/[,¥￥円\s]/g, "").replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0)).replace(/[－ー−]/g, "-");
    return /^-?\d+$/.test(n) ? parseInt(n, 10) : null;
  }
  return v === "" ? null : v;
}

function setPath(obj, path, value) {
  const parts = path.match(/[^.[\]]+/g);
  let o = obj;
  for (let i = 0; i < parts.length - 1; i++) o = o[/^\d+$/.test(parts[i]) ? +parts[i] : parts[i]];
  o[parts[parts.length - 1]] = value;
}

function edited() {
  recheck(true);
  if (current.demo) return;
  if (current.gold) { current.gold = false; const cb = $("#confirmBtn"); if (cb) cb.textContent = "確定して次へ"; }
  clearTimeout(saveTimer);
  const target = current;
  saveTimer = setTimeout(async () => {
    const rec = await db.getRecord(target.id);
    if (!rec) return;
    rec.receipt = clone(target.receipt); rec.credit_account = target.credit_account; rec.gold = target.gold;
    await db.putRecord(rec);
    syncSoon(4000);
  }, 500);
}

// ---------------------------------------------------------------- 検算の表示
function recheck() {
  current.checks = runChecks(current.receipt, current.demo ? DEMO_TODAY : todayISO(), (current.second && current.second.receipt) || null);
  current.journal = buildJournal(current.receipt, current.credit_account || null);
  renderChecks();
  renderJournal();
}

function renderChecks() {
  const c = current.checks;
  const mode = bindDetail.showAll === current.id ? "full" : viewMode();
  const allFailed = c.equations.filter((e) => !e.ok && e.level !== "info");
  const failed = allFailed.filter((e) => eqRelevant(e, mode, customFields()));
  const skipped = allFailed.length - failed.length;
  const passed = c.equations.filter((e) => e.ok);
  $("#summary").innerHTML = (failed.length
    ? `<div class="summary bad">検算 ${c.n_checks}件のうち ${failed.length}件が合いません<div class="muted">赤い項目を、写真の印字と見比べてください。</div></div>`
    : `<div class="summary good">${skipped ? "表示している欄の検算は、すべて一致" : `検算 ${c.n_checks}件、すべて一致`}<div class="muted">数字どうしの関係に矛盾はありません（勘定科目の正しさまでは確かめられません）。</div></div>`)
    + (skipped ? `<div class="muted skipnote">この表示モードで使わない欄の不一致が ${skipped}件あります（金額には影響しません）。<button class="link" id="showSkipped">表示する</button></div>` : "");
  if ($("#showSkipped")) $("#showSkipped").onclick = () => { bindDetail.showAll = current.id; renderChecks(); };
  $("#findings").innerHTML = failed.map((e, i) => `<div class="finding ${e.level === "warn" ? "warn" : ""}" data-f="${i}">
      <div class="ft">${esc(e.title)}</div><div class="fd">${esc(e.detail)}</div>
      ${e.hint ? `<div class="fh">→ ${esc(e.hint)}</div>` : ""}</div>`).join("")
    + (passed.length ? `<details class="passed"><summary>一致した検算（${passed.length}件）</summary>
        ${passed.map((e) => `<div class="row">✓ ${esc(e.detail)}</div>`).join("")}</details>` : "");
  $$(".finding").forEach((div) => (div.onclick = () => {
    const e = failed[+div.dataset.f];
    let first = null;
    for (const p of e.suspects.length ? e.suspects : e.fields) {
      const el = document.querySelector(`[data-path="${p}"]`) || document.querySelector(`[data-row="${p}"]`);
      if (!el) continue;
      const target = el.type === "checkbox" ? el.parentElement : el;
      const fold = el.closest("details.more"); if (fold) fold.open = true;
      if (el.closest("[data-sec][hidden]")) { bindDetail.showAll = current.id; applyView(); }
      target.classList.remove("flash"); void target.offsetWidth; target.classList.add("flash");
      first = first || target;
    }
    if (first) first.scrollIntoView({ behavior: "smooth", block: "center" });
  }));
  $$("#detailBody [data-path]").forEach((inp) => {
    const target = inp.type === "checkbox" ? inp.parentElement : inp;
    target.classList.remove("st-suspect", "st-doubt", "st-verified");
    const st = c.field_status[inp.dataset.path];
    if (st) target.classList.add("st-" + st);
  });
  $$("#detailBody .item[data-row]").forEach((d) => d.classList.toggle("st-row-suspect", c.field_status[d.dataset.row] === "suspect"));
  $$("#detailBody details.more").forEach((d) => { if (d.querySelector(".st-suspect, .st-doubt")) d.open = true; });   // 引っかかった欄は隠さない
  applyView();
}

function renderJournal() {
  const j = current.journal, el = $("#journal");
  if (!el) return;
  if (!j.lines.length) { el.innerHTML = `<div class="muted">品目を読み取ると、ここに仕訳が表示されます</div>`; return; }
  const credit = current.credit_account || j.credit_account;
  const copts = CREDIT_ACCOUNTS.includes(credit) ? CREDIT_ACCOUNTS : [credit, ...CREDIT_ACCOUNTS];
  el.innerHTML = `
    <div class="muted">借方</div>
    ${j.lines.map((l) => `<div class="jline"><div class="acc">${esc(l.debit_account)}</div><div class="amt">${yenFmt(l.amount)}</div>
      <div class="meta">${esc(l.tax_category)}・${esc(l.invoice)}</div></div>`).join("")}
    <div class="field" style="border-bottom:none;margin-top:6px"><label>貸方</label><select id="creditSel">
      ${copts.map((a) => `<option ${a === credit ? "selected" : ""}>${esc(a)}</option>`).join("")}</select></div>
    <div class="muted">摘要：${esc(j.memo)}</div>
    ${current.checks.n_fail ? `<div class="jcheck ng">✗ 上の検算で合わない項目があります。読み間違いを直すと、仕訳も正しくなります</div>` : ""}
    ${j.checks.map((c) => `<div class="jcheck ${c.ok ? "ok" : "ng"}">${c.ok ? "✓" : "✗"} ${esc(c.title)}：${esc(c.detail)}</div>`).join("")}
    ${j.notes.map((n) => `<div class="muted">・${esc(n)}</div>`).join("")}`;
  $("#creditSel").onchange = (e) => { current.credit_account = e.target.value; edited(); };
}

// ---------------------------------------------------------------- 勘定科目の提案
// 提案を取り、品目に入れる。AIが使えなければ、かんたんなルールで推定する
async function suggestFor(receipt) {
  const key = ownKey() || HOSTED;
  let res = null, source = "ai", err = null;
  try { res = await suggestAccounts(receipt, DEFAULT_ACCOUNTS, key, key === HOSTED ? DEFAULT_MODEL : db.getSetting("model", DEFAULT_MODEL)); }
  catch (e) { err = e.message; }
  if (!res) {
    source = "rule";
    res = { items: (receipt.items || []).map((it, i) => {
      const [account, reason] = ruleAccount(String(it.name || ""), receipt.store_name || "");
      return { index: i, account, reason, confidence: "low", alternatives: [] };
    }) };
  }
  for (const s of res.items) {
    const it = (receipt.items || [])[s.index];
    if (!it) continue;
    Object.assign(it, { account: s.account, account_ai: s.account, account_reason: s.reason, account_conf: s.confidence,
      account_alts: s.alternatives, account_src: source });
  }
  return { res, source, err };
}

async function suggest() {
  const target = current;
  const btn = $("#suggestBtn");
  if (btn) { btn.disabled = true; btn.textContent = "提案中…"; }
  const { res, source, err } = await suggestFor(target.receipt);
  if (err) toast("AIの提案に失敗したので、かんたんなルールで推定しました：" + err, true, 7000);
  if (!target.demo) {
    const rec = await db.getRecord(target.id);
    if (rec) { rec.receipt = clone(target.receipt); rec.accounts_ai = { ...res, source }; await db.putRecord(rec); }
  }
  if (current === target && !$("#detail").hidden) renderDetail();
}

// ---------------------------------------------------------------- 写真ビューア
function openViewer(url) {
  const v = $("#viewer");
  $("img", v).src = url;
  v.classList.remove("zoom");
  v.hidden = false;
  v.onclick = () => { if (v.classList.contains("zoom")) v.hidden = true; else v.classList.add("zoom"); };
}

// ---------------------------------------------------------------- 体験版の残り枚数
hosted.url = cloud.sbUrl() + "/functions/v1/read";
hosted.key = cloud.PUBLIC_KEY;
hosted.token = () => cloud.token();
hosted.onRemaining = (n) => { db.setSetting("trialLeft", String(n)); renderUsage(); };
function renderUsage() {
  const el = $("#usageLine"); if (!el) return;
  const own = !!ownKey(), left = db.getSetting("trialLeft", "");
  $$(".ownkey").forEach((c) => { c.hidden = !FULL; });        // キー・モデル・二次読取の欄は、展示用の版にだけ出す
  const tag = $("#edTag"); if (tag) tag.textContent = FULL ? "展示用" : "体験版";
  el.hidden = own;
  const monthly = db.getSetting("trialPeriod", "") === "month";      // 月ごとの枠があるスペース
  el.textContent = left === "" ? "体験版：キーの設定なしで読み取れます"
    : monthly ? (Number(left) > 0 ? `今月あと ${left}枚 読み取れます（毎月1日にもどります）` : "今月の枚数を使い切りました（来月1日にもどります）")
    : Number(left) > 0 ? `体験版：あと ${left}枚 読み取れます` : "体験版の枚数を使い切りました（デモは引き続き見られます）";
  el.classList.toggle("out", left !== "" && Number(left) <= 0);
}
async function refreshUsage() {
  if (ownKey()) return renderUsage();
  try {
    const u = await cloud.usage();
    if (u && typeof u.remaining === "number") { db.setSetting("trialLeft", String(u.remaining)); db.setSetting("trialPeriod", u.period || ""); }
  } catch { /* つながらないときは前の数字のまま */ }
  renderUsage();
}

// ---------------------------------------------------------------- クラウド同期
let syncTimer = null;
function syncSoon(ms = 300) {
  if (!cloud.status().loggedIn) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => runSync(false), ms);
}
async function runSync(show) {
  if (!cloud.status().loggedIn) return null;
  const r = await cloud.sync();
  renderCloud();
  if (r.error) { if (show) toast("同期できませんでした：" + r.error, true, 6000); return r; }
  if (r.pulled || r.deleted) { if (!$("#home").hidden) renderHome(); }
  if (show) toast(r.pulled || r.pushed || r.deleted ? `同期しました（受信 ${r.pulled}・送信 ${r.pushed}${r.deleted ? "・削除 " + r.deleted : ""}）` : "同期しました（変更なし）");
  return r;
}
function renderCloud() {
  const st = cloud.status();
  const line = $("#syncLine");
  if (line) {
    const hm = st.lastSync ? new Date(st.lastSync).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
    line.className = "syncline" + (st.loggedIn ? (st.lastError ? " err" : " ok") : "");
    line.textContent = !st.loggedIn ? "パソコン版とつなぐと、撮った領収書が届きます ›"
      : st.lastError ? "同期できていません（押すと設定を開きます）" : `パソコン版と同期済み${hm ? "（" + hm + "）" : ""}`;
  }
  if (!$("#cloudOut")) return;
  $("#cloudOut").hidden = st.loggedIn; $("#cloudIn").hidden = !st.loggedIn;
  $("#codeBtn").classList.toggle("primary", !st.loggedIn);          // つないだあとは、目立たせない
  $("#codeBtn").textContent = st.loggedIn ? "もう1台つなぐ（合言葉を表示する）" : "合言葉を表示する";
  if (st.loggedIn) {
    const t = st.lastSync ? new Date(st.lastSync).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "まだ";
    $("#cloudState").textContent = st.lastError ? `前回の同期でエラー：${st.lastError}` : `最後の同期：${t}`;
  }
}
async function showCode() {
  loading("合言葉を作っています…", "");
  try {
    const code = await cloud.pairCreate();
    $("#codeText").textContent = code.slice(0, 4) + " " + code.slice(4);
    $("#codeBox").hidden = false;
    renderCloud();
    runSync(false);
  } catch (e) { toast(e.message || String(e), true, 6000); }
  finally { hideLoading(); }
}
async function enterCode() {
  const code = $("#pairInput").value.trim();
  if (code.replace(/[^A-Za-z0-9]/g, "").length < 8) { toast("合言葉（8文字以上）を入れてください", true); return; }
  loading("つないでいます…", "");
  try {
    const r = await cloud.pairClaim(code);
    $("#pairInput").value = "";
    renderCloud();
    loading("同期しています…", "");
    await runSync(true);
    refreshUsage();
    if (r && r.account) toast(`アカウント「${r.label || "名前なし"}」に入りました。この端末の領収書もアカウントに入れました`, false, 6000);
  } catch (e) { toast(e.message || String(e), true, 6000); }
  finally { hideLoading(); }
}

// ---------------------------------------------------------------- 設定
async function openSettings() {
  showView("settings");
  const key = db.getSetting("apiKey");
  $("#keyInput").value = "";
  $("#keyInput").type = "password";
  $("#keyState").textContent = key ? `設定済み（…${key.slice(-4)}）` : "まだ設定されていません";
  $("#modelSel").value = db.getSetting("model", DEFAULT_MODEL);
  $("#secondSel").value = db.getSetting("secondModel", "");
  $("#ver").textContent = ` v${VERSION}`;
  renderCloud();
  const recs = await prepareExport();
  $("#dataInfo").textContent = `読み取った領収書 ${recs.length}件（うち確定 ${prepared.csvCount}件）を、この端末に保存しています。`;
}

// 書き出す CSV は表示モードに合わせる（会計＝仕訳の形、簡易・カスタム＝費目と金額＋選んだ欄）
const modeCsv = (entries) => (viewMode() === "full" ? toGenericCsv(entries) : toModeCsv(entries, viewMode(), customFields()));

// 共有は「ボタンを押した瞬間」に呼ぶ必要があるので、先に書き出す中身を用意しておく（ホームと設定の両方のボタンで使う）
async function prepareExport() {
  const recs = await db.listRecords();
  const gold = recs.filter((r) => r.gold).map((r) => ({ id: r.id, receipt: r.gold_receipt || r.receipt, journal: buildJournal(r.gold_receipt || r.receipt, r.credit_account || null) }))
    .sort((a, b) => ((a.journal.date || "") + a.id < (b.journal.date || "") + b.id ? -1 : 1));
  prepared = {
    csv: gold.length ? modeCsv(gold) : null, csvCount: gold.length,
    json: JSON.stringify(recs.map(({ image, ...rest }) => rest), null, 2),
  };
  $("#exportCsv").textContent = `確定した仕訳を CSV で書き出す（${gold.length}件）`;
  const hb = $("#homeCsv");
  if (hb) { hb.textContent = gold.length ? `確定した ${gold.length}件を CSV で書き出す` : "CSV で書き出す（確定 0件）"; hb.disabled = !gold.length; }
  return recs;
}

async function shareFile(name, text, type) {
  const blob = new Blob([text], { type });
  const file = new File([blob], name, { type });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: name }); return; }
  } catch (e) {
    if (e.name === "AbortError") return;
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

const stamp = () => todayISO().replace(/-/g, "");

// ---------------------------------------------------------------- デモ
async function loadDemos() {
  if (demos.length) return demos;
  demos = [];
  for (const n of [1, 2, 3]) {
    const d = await (await fetch(`samples/demo${n}.json`)).json();
    demos.push({ id: `demo${n}`, title: d.title, receipt: normalize(d.receipt), image_url: `samples/demo${n}.jpg` });
  }
  return demos;
}

// ---------------------------------------------------------------- 起動
function init() {
  $("#camInput").onchange = (e) => { handleFiles(e.target.files); e.target.value = ""; };
  $("#libInput").onchange = (e) => { handleFiles(e.target.files); e.target.value = ""; };
  $("#openSettings").onclick = openSettings;
  $("#hideTip").onclick = () => { db.setSetting("hideTip", "1"); $("#installTip").hidden = true; };
  $("#backBtn").onclick = () => { reviewQueue = []; goHome(); };
  $("#reviewBtn").onclick = reviewTodo;
  $("#pickToggle").onclick = () => { picking = !picking; if (!picking) picked.clear(); renderHome(); };
  $$("#histFilter button").forEach((b) => (b.onclick = () => { histFilter = b.dataset.f; renderHome(); }));
  $("#pickAll").onclick = () => { const shown = homeRows.filter(histMatch); const all = shown.every((h) => picked.has(h.id)); shown.forEach((h) => (all ? picked.delete(h.id) : picked.add(h.id))); renderHome(); };
  $("#pickConfirm").onclick = batchConfirm;
  $("#pickSuggest").onclick = batchSuggest;
  $("#pickExport").onclick = batchExport;
  $("#pickDelete").onclick = batchDelete;
  $("#settingsBack").onclick = goHome;
  $("#demoBtn").onclick = async () => {
    if ($("#demoList").innerHTML.trim()) {                 // もう一度押すと閉じる
      $("#demoList").innerHTML = ""; $("#demoBtn").textContent = "デモを見る"; return;
    }
    try {
      const list = await loadDemos();
      $("#demoBtn").textContent = "デモを閉じる";
      $("#demoList").innerHTML = `<h2>デモ（架空の領収書）</h2>` + list.map((d, i) => `<button class="hist" data-i="${i}">
        <img src="${esc(d.image_url)}" alt=""><div class="grow"><div class="t">${esc(d.title)}</div>
        <div class="s"><span class="badge demo">デモ</span></div></div></button>`).join("");
      $$("#demoList .hist").forEach((b) => (b.onclick = () => openDemo(list[+b.dataset.i])));
      $("#demoList").scrollIntoView({ behavior: "smooth" });
    } catch (e) { toast("デモを読み込めませんでした", true); }
  };
  $("#keySave").onclick = () => {
    const v = $("#keyInput").value.trim();
    if (!v.startsWith("sk-ant-")) { toast("APIキーは sk-ant- で始まる文字列です", true); return; }
    db.setSetting("apiKey", v);
    $("#keyInput").value = "";
    $("#keyState").textContent = `設定済み（…${v.slice(-4)}）`;
    toast("APIキーを保存しました");
    renderUsage();
  };
  $("#syncLine").onclick = () => (cloud.status().loggedIn && !cloud.status().lastError ? runSync(true) : openSettings());
  $("#keyClear").onclick = () => {
    if (!db.getSetting("apiKey")) return;
    if (!confirm("保存した APIキーを消して、体験版（キーなし）に戻しますか？")) return;
    db.setSetting("apiKey", ""); $("#keyState").textContent = "まだ設定されていません"; renderUsage(); refreshUsage(); toast("APIキーを消しました");
  };
  $("#codeBtn").onclick = showCode;
  $("#pairBtn").onclick = enterCode;
  $("#cloudSync").onclick = async () => { loading("同期しています…", ""); try { await runSync(true); } finally { hideLoading(); } };
  $("#cloudLogout").onclick = () => {
    if (!confirm("同期を止めますか？（この端末の領収書は残ります。クラウドの領収書も消えません）")) return;
    cloud.unlink(); $("#codeBox").hidden = true; renderCloud(); toast("同期を止めました");
  };
  document.addEventListener("visibilitychange", () => { if (!document.hidden) syncSoon(500); });
  $("#keyShow").onclick = () => { const k = $("#keyInput"); k.type = k.type === "password" ? "text" : "password"; };
  $("#modelSel").onchange = (e) => { db.setSetting("model", e.target.value); toast("モデルを変更しました"); };
  $("#secondSel").onchange = (e) => { db.setSetting("secondModel", e.target.value); toast(e.target.value ? "二次読取を使います" : "二次読取を使いません"); };
  $("#exportCsv").onclick = $("#homeCsv").onclick = () => {
    if (!prepared.csv) { toast("確定した領収書がまだありません", true); return; }
    shareFile(`journal_${stamp()}.csv`, prepared.csv, "text/csv");
  };
  $("#exportJson").onclick = () => shareFile(`receipts_${stamp()}.json`, prepared.json || "[]", "application/json");
  $("#clearData").onclick = async () => {
    if (!confirm(cloud.status().loggedIn
      ? "この端末に保存した領収書をすべて削除します。クラウドにある領収書は消えず、次の同期でこの端末に戻ります。よろしいですか？"
      : "この端末に保存した領収書をすべて削除します。元に戻せません。よろしいですか？")) return;
    await db.clearAll(); db.setSetting("cloudLastPull", ""); toast("削除しました"); openSettings();
  };
  renderHome();
  renderCloud();
  refreshUsage();
  syncSoon(800);
}

init();
