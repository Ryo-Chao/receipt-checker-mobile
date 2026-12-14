// Claude API で領収書の写真を読み取る（ブラウザから直接呼ぶ）
// APIキーはこの端末の中だけに保存し、Anthropic 以外には送らない。
import { ACCOUNT_PROMPT, ACCOUNT_SCHEMA, DEFAULT_MODEL, PROMPT, RECEIPT_SCHEMA } from "./schema.js";

export { DEFAULT_MODEL };
const DIRECT_URL = "https://api.anthropic.com/v1/messages";
// パソコン版の中では、アプリが中継する（APIキーは画面に渡らない）
const apiUrl = () => globalThis.RC_API_URL || DIRECT_URL;

export class ReaderError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

const HINTS = {
  400: "リクエストの形式に問題があります",
  401: "APIキーが正しくありません。設定から入れ直してください",
  403: "このAPIキーでは利用できません",
  404: "モデル名が見つかりません。設定のモデルを確認してください",
  413: "画像が大きすぎます",
  429: "短時間に送りすぎました。少し待ってから試してください",
  500: "Claude 側で一時的なエラーが起きました。少し待ってから試してください",
  529: "Claude が混み合っています。少し待ってから試してください",
};

// 体験版：自分のキーがないときは、サーバーの中継を使う（キーはサーバーにあり、回数に上限がある）。
// apiKey に HOSTED を渡すと中継を使う。場所と身元は app.js が入れる
// 領収書ではない写真を読んだときの形：合計・店名・日付がなく、金額のある品目もない
export const looksEmpty = (r) => !r || ((r.total === null || r.total === undefined) && !r.store_name && !r.date
  && !(r.items || []).some((it) => it.amount !== null && it.amount !== undefined));
export const HOSTED = "hosted";
export const hosted = { url: null, key: null, token: null, onRemaining: null };
const HOSTED_TYPES = ["quota_device", "quota_day", "setup", "auth", "bad_request", "too_large"];

export async function post(body, apiKey, timeoutMs = 180000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const useHosted = apiKey === HOSTED && !globalThis.RC_API_URL;
  let res;
  try {
    let url = apiUrl(), headers = {
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
      "anthropic-dangerous-direct-browser-access": "true",
    };
    if (useHosted) {
      url = hosted.url;
      headers = { apikey: hosted.key, Authorization: "Bearer " + (await hosted.token()), "content-type": "application/json" };
    }
    res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  } catch (e) {
    if (e.name === "AbortError") throw new ReaderError(`${timeoutMs / 1000}秒待っても応答がありませんでした。もう一度試してください。`);
    if (e instanceof ReaderError) throw e;
    if (useHosted && e && e.name === "Error" && e.message && !/fetch|network|load failed/i.test(e.message)) throw new ReaderError(e.message);   // 身元を作れなかった、など
    throw new ReaderError(useHosted ? "サーバーに接続できませんでした。インターネット接続を確認してください。" : "Claude API に接続できませんでした。インターネット接続を確認してください。");
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* 下で扱う */ }
  if (useHosted) {
    const left = res.headers.get("x-rc-remaining");
    if (left !== null && hosted.onRemaining) hosted.onRemaining(Number(left));
    if (!res.ok && HOSTED_TYPES.includes(data?.error?.type)) {
      const e = new ReaderError(data.error.message, res.status);
      e.kind = data.error.type;
      throw e;
    }
    if (res.status === 404) throw new ReaderError("サーバーの準備ができていません（読み取りの中継が見つかりません）。", 404);
  }
  if (!res.ok) {
    const msg = data?.error?.message || text.slice(0, 200);
    const base = HINTS[res.status] || `エラーが起きました（${res.status}）`;
    throw new ReaderError(msg ? `${base}。（詳細: ${msg}）` : base + "。", res.status);
  }
  if (!data) throw new ReaderError("Claude の応答を読めませんでした。");
  return data;
}

export function parseJsonText(data) {
  let text = (data.content || []).filter((b) => b.type === "text").map((b) => b.text || "").join("").trim();
  if (!text) return null;
  const i = text.indexOf("{"), j = text.lastIndexOf("}");
  if (i < 0 || j < 0) return null;
  try { return JSON.parse(text.slice(i, j + 1)); } catch { return null; }
}

export function normalize(r) {
  const out = {};
  for (const k of Object.keys(RECEIPT_SCHEMA.properties)) {
    let v = r ? r[k] : undefined;
    if (v === undefined) v = null;
    if (typeof v === "string") v = v.replace(/[\u200b-\u200d\ufeff]/g, "");  // 見えない文字（ゼロ幅スペースなど）を取り除く
    if (typeof v === "string" && v.trim() === "") v = null;
    out[k] = v;
  }
  for (const k of ["items", "adjustments", "tax_lines", "unreadable_fields"]) out[k] = out[k] || [];
  out.tax_mode = out.tax_mode || "unknown";
  return out;
}

const imageContent = (b64, extra = "") => [
  { type: "image", source: { type: "base64", media_type: "image/jpeg", data: b64 } },
  { type: "text", text: PROMPT + extra },
];

export async function readReceipt(jpegB64, apiKey, model = DEFAULT_MODEL) {
  if (!apiKey) throw new ReaderError("APIキーが設定されていません。");
  const t0 = performance.now();
  let data = null, method = "structured";
  try {
    data = await post({
      model, max_tokens: 8192,
      output_config: { format: { type: "json_schema", schema: RECEIPT_SCHEMA } },
      messages: [{ role: "user", content: imageContent(jpegB64) }],
    }, apiKey);
  } catch (e) {
    if (e.status !== 400) throw e;
  }
  if (!data) {
    method = "tool";
    data = await post({
      model, max_tokens: 8192,
      tools: [{ name: "record_receipt", description: "領収書の印字内容を記録する", input_schema: RECEIPT_SCHEMA }],
      tool_choice: { type: "auto" },
      messages: [{ role: "user", content: imageContent(jpegB64, "\n\n必ず record_receipt ツールを1回だけ呼んで記録してください。") }],
    }, apiKey);
  }
  if (data.stop_reason === "max_tokens") throw new ReaderError("読み取り結果が長すぎて途中で切れました。もう一度試してください。");
  if (data.stop_reason === "refusal") throw new ReaderError("Claude がこの画像の読み取りを断りました。別の写真で試してください。");
  let receipt = null;
  for (const b of data.content || []) if (b.type === "tool_use" && b.name === "record_receipt") receipt = b.input || {};
  if (!receipt) receipt = parseJsonText(data);
  if (!receipt) throw new ReaderError("読み取り結果を取り出せませんでした。もう一度試してください。");
  return { receipt: normalize(receipt), model: data.model || model, usage: data.usage || {},
           seconds: Math.round((performance.now() - t0) / 100) / 10, method };
}

export async function suggestAccounts(receipt, accounts, apiKey, model = DEFAULT_MODEL) {
  if (!apiKey) throw new ReaderError("APIキーが設定されていません。");
  const items = receipt.items || [];
  const lines = items.map((it, i) => `${i}: ${it.name}  ${it.amount}円`).join("\n");
  const prompt = ACCOUNT_PROMPT
    .replace("{store}", receipt.store_name || "（不明）")
    .replace("{payment}", receipt.payment_method || "（不明）")
    .replace("{items}", lines || "（なし）")
    .replace("{accounts}", accounts.join("、"));
  const schema = JSON.parse(JSON.stringify(ACCOUNT_SCHEMA));
  schema.properties.items.items.properties.account.enum = [...accounts];
  const data = await post({
    model, max_tokens: 4096,
    output_config: { format: { type: "json_schema", schema } },
    messages: [{ role: "user", content: prompt }],
  }, apiKey, 90000);
  const parsed = parseJsonText(data);
  if (!parsed || !Array.isArray(parsed.items)) throw new ReaderError("勘定科目の提案を取り出せませんでした。");
  const out = [];
  for (const s of parsed.items) {
    const i = s.index;
    if (!Number.isInteger(i) || i < 0 || i >= items.length) continue;
    let acc = s.account || "", reason = s.reason || "", conf = s.confidence || "medium";
    if (!accounts.includes(acc)) { reason = `（一覧にない「${acc}」を提案したため雑費に置き換え）` + reason; acc = "雑費"; conf = "low"; }
    out.push({ index: i, account: acc, reason: reason.slice(0, 60), confidence: conf,
               alternatives: (s.alternatives || []).filter((a) => accounts.includes(a) && a !== acc).slice(0, 2) });
  }
  return { items: out, model: data.model || model };
}
