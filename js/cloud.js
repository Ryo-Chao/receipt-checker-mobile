// クラウド同期（Supabase）。スマホ版とパソコン版で、同じアカウントの領収書をそろえる。
// - 同期するもの：写真・読み取り結果・直した内容・確定の状態・二次読取の結果
// - 同期しないもの：Claude の APIキー
// - 両方で同じ領収書を直したときは、あとで直した方を残す
import * as db from "./db.js";

const DEFAULT_URL = "https://sxuqybekqmgxevcejhgm.supabase.co";
const SB_KEY = "sb_publishable_4LK5m-hwMPTYxm9he7BMSQ_M8VJ-znl";
const sbUrl = () => db.getSetting("sbUrl", "") || DEFAULT_URL;     // テストのときだけ差し替える
const TABLE = "receipts", BUCKET = "receipts";

const MESSAGES = {
  invalid_credentials: "メールアドレスかパスワードが違います。",
  user_already_exists: "このメールアドレスはすでに登録されています。「ログイン」を押してください。",
  weak_password: "パスワードは6文字以上にしてください。",
  email_address_invalid: "メールアドレスの形が正しくありません。",
  over_request_rate_limit: "操作が多すぎます。少し待ってからもう一度試してください。",
  email_not_confirmed: "メールアドレスの確認が終わっていません。",
};

export class CloudError extends Error {
  constructor(msg, status, code) { super(msg); this.status = status; this.code = code; }
}

async function request(method, path, { token, body, headers, blob } = {}) {
  const h = { apikey: SB_KEY, Authorization: `Bearer ${token || SB_KEY}`, ...(headers || {}) };
  let data;
  if (body instanceof Blob) data = body;
  else if (body !== undefined) { data = JSON.stringify(body); h["Content-Type"] = "application/json"; }
  let res;
  try { res = await fetch(sbUrl() + path, { method, headers: h, body: data }); }
  catch { throw new CloudError("クラウドに接続できませんでした。通信の状態を確かめてください。"); }
  if (!res.ok) {
    let j = {};
    try { j = await res.json(); } catch { /* 本文なし */ }
    const code = j.error_code || j.code;
    throw new CloudError(MESSAGES[code] || j.msg || j.message || j.error_description || `エラー（${res.status}）`, res.status, code);
  }
  if (blob) return res.blob();
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

// ---------------------------------------------------------------- ログイン
const loadSession = () => { try { return JSON.parse(db.getSetting("cloud", "") || "null"); } catch { return null; } };
const saveSession = (s) => db.setSetting("cloud", s ? JSON.stringify(s) : "");
function toSession(j) {
  if (!j || !j.access_token) throw new CloudError("ログインできませんでした（メールの確認が必要な設定になっている可能性があります）。");
  return { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Math.floor(Date.now() / 1000) + (j.expires_in || 3600),
           user_id: j.user.id, email: j.user.email };
}
export const status = () => { const s = loadSession(); return { loggedIn: !!(s && s.refresh_token), email: s ? s.email : null, lastSync: db.getSetting("cloudLastSync", ""), lastError: db.getSetting("cloudLastError", "") }; };
export async function signUp(email, password) { const s = toSession(await request("POST", "/auth/v1/signup", { body: { email, password } })); saveSession(s); return s; }
export async function signIn(email, password) { const s = toSession(await request("POST", "/auth/v1/token?grant_type=password", { body: { email, password } })); saveSession(s); return s; }
export function signOut() { saveSession(null); db.setSetting("cloudLastPull", ""); db.setSetting("cloudLastError", ""); }

async function fresh() {
  let s = loadSession();
  if (!s || !s.refresh_token) return null;
  if (s.expires_at - Date.now() / 1000 < 120) {
    try { s = toSession(await request("POST", "/auth/v1/token?grant_type=refresh_token", { body: { refresh_token: s.refresh_token } })); saveSession(s); }
    catch (e) {
      if (e.status === 400 || e.status === 401) { saveSession(null); throw new CloudError("ログインの期限が切れました。もう一度ログインしてください。", e.status, "session_expired"); }
      throw e;
    }
  }
  return s;
}

// ---------------------------------------------------------------- 端末の記録 ⇔ クラウドの形
const DOC_KEYS = ["id", "created", "source_name", "model", "seconds", "receipt_ai", "receipt", "gold", "credit_account", "accounts_ai", "second", "confirmed", "edited"];
export function toDoc(rec) {
  const d = {};
  for (const k of DOC_KEYS) d[k] = rec[k] ?? null;
  d.gold = !!rec.gold;
  d.receipt_ai = rec.receipt_ai || rec.receipt;
  if (rec.gold && rec.gold_receipt) d.receipt = rec.gold_receipt;
  return d;
}
export function fromDoc(doc, old) {
  return { ...(old || {}), ...doc, usage: (old && old.usage) || {}, receipt_ai: doc.receipt_ai || doc.receipt, receipt: doc.receipt || doc.receipt_ai,
           gold: !!doc.gold, gold_receipt: doc.gold ? doc.receipt : null, image: (old && old.image) || null };
}

// ---------------------------------------------------------------- 同期
let running = null;
export function sync() {
  if (!running) running = doSync().finally(() => { running = null; });
  return running;
}

async function doSync() {
  const stats = { pulled: 0, pushed: 0, deleted: 0 };
  let s;
  try {
    s = await fresh();
    if (!s) return { skipped: true };
    const tok = s.access_token;
    if (db.getSetting("cloudUser", "") !== s.user_id) { db.setSetting("cloudUser", s.user_id); db.setSetting("cloudLastPull", ""); }

    // 1) クラウドで変わった分を受け取る
    let newest = db.getSetting("cloudLastPull", ""), offset = 0;
    const since = newest;
    for (;;) {
      let q = `select=id,data,image_path,deleted,updated_at&order=updated_at.asc&limit=200&offset=${offset}`;
      if (since) q += `&updated_at=gt.${encodeURIComponent(since)}`;
      const rows = (await request("GET", `/rest/v1/${TABLE}?${q}`, { token: tok })) || [];
      for (const row of rows) {
        if (!newest || row.updated_at > newest) newest = row.updated_at;
        const local = await db.getRecord(row.id);
        if (local && local.remote_updated_at === row.updated_at) continue;            // 自分が送った分
        if (row.deleted) { if (local) { await db.deleteRecord(row.id, { fromCloud: true }); stats.deleted++; } continue; }
        const doc = row.data || {};
        if (local && local.dirty && (local.edited || "") >= (doc.edited || "")) continue; // 手元の方が新しい → あとで送る
        const rec = fromDoc(doc, local);
        if (!rec.image && row.image_path) {
          try { rec.image = await request("GET", `/storage/v1/object/authenticated/${BUCKET}/${row.image_path.split("/").map(encodeURIComponent).join("/")}`, { token: tok, blob: true }); }
          catch { /* 写真はあとで取り直す */ }
        }
        Object.assign(rec, { dirty: false, remote_updated_at: row.updated_at, image_uploaded: !!row.image_path });
        await db.putRecord(rec, { fromCloud: true });
        stats.pulled++;
      }
      if (rows.length < 200) break;
      offset += 200;
    }

    // 2) 端末で消した分を伝える
    for (const id of db.tombstones()) {
      await request("POST", `/rest/v1/${TABLE}?on_conflict=user_id,id`, { token: tok, body: { id, data: { id }, deleted: true },
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" } });
      db.clearTombstone(id);
    }

    // 3) 端末で変わった分を送る
    for (const rec of await db.listRecords()) {
      if (!rec.dirty && rec.remote_updated_at) continue;
      const path = `${s.user_id}/${rec.id}.jpg`;
      if (rec.image && !rec.image_uploaded) {
        await request("POST", `/storage/v1/object/${BUCKET}/${path.split("/").map(encodeURIComponent).join("/")}`, { token: tok, body: rec.image,
          headers: { "Content-Type": "image/jpeg", "x-upsert": "true" } });
      }
      if (!rec.edited) rec.edited = rec.confirmed || rec.created || new Date().toISOString();
      const row = { id: rec.id, data: toDoc(rec), deleted: false };
      if (rec.image) row.image_path = path;
      const out = await request("POST", `/rest/v1/${TABLE}?on_conflict=user_id,id`, { token: tok, body: row,
        headers: { Prefer: "resolution=merge-duplicates,return=representation" } });
      // 送っている間に端末でまた直されていたら、次の同期でもう一度送る
      const now = await db.getRecord(rec.id);
      if (!now) continue;
      const changed = (now.edited || "") !== (rec.edited || "");
      Object.assign(now, { dirty: changed, remote_updated_at: out && out[0] ? out[0].updated_at : now.remote_updated_at, image_uploaded: !!rec.image, edited: now.edited || rec.edited });
      await db.putRecord(now, { fromCloud: true });
      stats.pushed++;
    }

    db.setSetting("cloudLastPull", newest || "");
    db.setSetting("cloudLastSync", new Date().toISOString());
    db.setSetting("cloudLastError", "");
    return stats;
  } catch (e) {
    db.setSetting("cloudLastError", e.message || String(e));
    return { error: e.message || String(e), ...stats };
  }
}
