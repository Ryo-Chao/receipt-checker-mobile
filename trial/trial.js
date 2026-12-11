// 試用：AIの読み取り結果を写真と見比べて、間違っている行をタップしてもらう
// 群 a = 検算の「要確認」を表示する／群 b = 表示しない。リンクの ?g=a / ?g=b で決める（なければ無作為）
import { rowsOf, checksOf, encodeResult } from "./trial-common.js";

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
let group = params.get("g");
if (group !== "a" && group !== "b") {
  try { group = localStorage.getItem("rc.trial.g"); } catch { group = null; }
  if (group !== "a" && group !== "b") group = Math.random() < 0.5 ? "a" : "b";
  try { localStorage.setItem("rc.trial.g", group); } catch { /* 保存できなくても続ける */ }
}

let data = null, order = [], pos = 0, marked = new Set(), t0 = 0;
const answers = [];

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

function show(id) {
  for (const v of ["start", "task", "done"]) $(v).hidden = v !== id;
  window.scrollTo(0, 0);
}

function render() {
  const st = data.items[order[pos]];
  $("progress").textContent = `${pos + 1} / ${order.length}`;
  $("photo").src = st.image;
  $("photo-box").classList.remove("zoom");
  $("photo-box").scrollTo(0, 0);
  const rows = rowsOf(st.receipt);
  const chk = group === "a" ? checksOf(st.receipt, st.today || data.today) : { status: {}, failed: [] };
  const table = document.createElement("table");
  table.className = "rows";
  for (const row of rows) {
    const tr = document.createElement("tr");
    if (row.sec) {
      tr.className = "sec";
      const td = document.createElement("td"); td.colSpan = 3; td.textContent = row.label; tr.append(td);
      table.append(tr); continue;
    }
    const s = chk.status[row.id];
    if (s) tr.classList.add(s);
    const k = document.createElement("td"); k.className = "k"; k.textContent = row.label;
    if (s) { const tag = document.createElement("span"); tag.className = `tag ${s}`; tag.textContent = "要確認"; k.append(tag); }
    const v = document.createElement("td"); v.className = "v"; v.textContent = row.value;
    const m = document.createElement("td"); m.className = "m";
    const paint = () => { tr.classList.toggle("marked", marked.has(row.id)); m.textContent = marked.has(row.id) ? "✕" : ""; };
    tr.addEventListener("click", () => { marked.has(row.id) ? marked.delete(row.id) : marked.add(row.id); paint(); });
    paint();
    tr.append(k, v, m);
    table.append(tr);
  }
  const box = $("reading");
  box.replaceChildren();
  const h = document.createElement("h3"); h.textContent = "AIの読み取り結果（間違っている行をタップ）";
  box.append(h, table);
  const cbox = $("checks");
  cbox.hidden = !(group === "a" && chk.failed.length);
  if (!cbox.hidden) {
    cbox.replaceChildren();
    const h3 = document.createElement("h3"); h3.textContent = "検算で合わなかったところ";
    const ul = document.createElement("ul");
    for (const f of chk.failed) { const li = document.createElement("li"); li.textContent = `${f.title}：${f.detail}`; ul.append(li); }
    cbox.append(h3, ul);
  }
  t0 = Date.now();
}

function next() {
  const st = data.items[order[pos]];
  answers.push([st.id, [...marked], Date.now() - t0]);
  marked = new Set();
  pos += 1;
  if (pos < order.length) { render(); window.scrollTo(0, 0); return; }
  const code = encodeResult({ v: 2, s: data.version, g: group, x: experience, w: wide() ? "pc" : "sp", n: $("nick").value.trim().slice(0, 20), d: new Date().toISOString().slice(0, 10), a: answers });
  $("code").value = code;
  $("line").href = "https://line.me/R/msg/text/?" + encodeURIComponent("AIチェック結果 " + code);
  show("done");
  submit(code);
}

// 結果の自動送信（書き込み専用。送れなかったときは LINE で送ってもらう）
const SB_URL = "https://sxuqybekqmgxevcejhgm.supabase.co";
const SB_KEY = "sb_publishable_4LK5m-hwMPTYxm9he7BMSQ_M8VJ-znl";
async function submit(code) {
  $("sending").hidden = false; $("sent-ok").hidden = true; $("fallback").hidden = true;
  let ok = false;
  for (let i = 0; i < 3 && !ok; i++) {
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 12000);
      const res = await fetch(`${SB_URL}/rest/v1/trial_results`, {
        method: "POST", signal: ctl.signal,
        headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json", Prefer: "return=minimal" },
        body: JSON.stringify({ code }),
      });
      clearTimeout(timer);
      ok = res.ok;
    } catch { /* もう一度 */ }
    if (!ok) await new Promise((r) => setTimeout(r, 1500));
  }
  $("sending").hidden = true; $("sent-ok").hidden = !ok; $("fallback").hidden = ok;
}

let experience = "";
const wide = () => window.matchMedia("(min-width: 900px)").matches;

async function main() {
  data = await (await fetch("stimuli.json", { cache: "no-store" })).json();
  $("n-items").textContent = data.items.length;
  $("hint-note").hidden = group !== "a";
  $("credits").textContent = data.credits || "";
  order = shuffle(data.items.map((_, i) => i));
  const exp = () => (document.querySelector('input[name="exp"]:checked') || {}).value || "";
  const ready = () => { $("go").disabled = !($("agree").checked && exp()); };
  $("agree").addEventListener("change", ready);
  document.querySelectorAll('input[name="exp"]').forEach((r) => r.addEventListener("change", ready));
  $("go").addEventListener("click", () => { if (!$("agree").checked || !exp()) return; experience = exp(); show("task"); render(); });
  // パソコンでは、写真をクリックすると拡大・縮小する
  if (!window.matchMedia("(pointer: coarse)").matches) $("photo-tip").textContent = "写真をクリックすると拡大します（スクロールで動かせます）";
  $("photo-box").addEventListener("click", () => { if (!window.matchMedia("(pointer: coarse)").matches) $("photo-box").classList.toggle("zoom"); });
  $("next").addEventListener("click", next);
  $("retry").addEventListener("click", () => submit($("code").value));
  $("copy").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText("AIチェック結果 " + $("code").value); $("copy").textContent = "コピーしました"; }
    catch { $("code").select(); }
  });
}

main().catch((e) => { document.body.textContent = "読み込みに失敗しました：" + e.message; });
