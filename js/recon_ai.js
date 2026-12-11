// 入金消込：入金明細と請求書一覧を Claude に渡し、どの入金がどの請求書の支払いかを提案してもらう。
// 返ってきた提案は recon.js の checkReconciliation で検算する。
import { DEFAULT_MODEL } from "./schema.js";
import { parseJsonText, post, ReaderError } from "./reader.js";

export const RECON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["matches", "unmatched_deposits", "readings"],
  properties: {
    matches: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["deposit_ids", "invoice_ids", "fee", "kind", "payer_relation", "reason", "confidence"],
        properties: {
          deposit_ids: { type: "array", items: { type: "string" } },
          invoice_ids: { type: "array", items: { type: "string" } },
          fee: { type: "integer" },
          kind: { type: "string", enum: ["exact", "fee_deducted", "combined", "partial", "other"] },
          payer_relation: { type: "string", enum: ["same", "different", "unknown"] },
          reason: { type: "string" },
          confidence: { type: "string", enum: ["high", "medium", "low"] },
        },
      },
    },
    unmatched_deposits: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["deposit_id", "reason", "suggestion"],
        properties: {
          deposit_id: { type: "string" },
          reason: { type: "string" },
          suggestion: { type: "string" },
        },
      },
    },
    readings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["customer", "kana"],
        properties: { customer: { type: "string" }, kana: { type: "string" } },
      },
    },
  },
};

export const RECON_PROMPT = `あなたは経理担当者の補助です。銀行口座の入金明細と、まだ回収していない請求書の一覧を照合し、どの入金がどの請求書の支払いかを提案してください。

ルール：
- 振込名義は銀行の表記（半角カナ、法人格は「ｶ)」＝株式会社、「ﾕ)」＝有限会社、「ﾄﾞ)」＝合同会社 などの略称、長音は「-」）です。取引先名の読みと照らし合わせてください。
- 入金額が請求額より少し少ないときは、先方が振込手数料（110〜990円程度）を差し引いて振り込んだことが多いです（kind = fee_deducted）。
- 1回の入金で、同じ取引先の複数の請求書をまとめて払うことがあります（kind = combined）。請求書の組み合わせで金額が合うか確かめてください。
- 親会社・グループ会社・代表者個人などの名義で入金されることがあります。そのときは payer_relation = different とし、理由に書いてください。
- 請求額の一部だけの入金は kind = partial とします。
- fee は「請求額の合計 − 入金額の合計」です（partial のときは 0）。
- 同じ取引先に同じ金額の請求書が複数あるときは、古い（請求日が早い）ものから充てるのを基本とし、理由に書いてください。
- どの請求書とも結びつけられない入金は、無理に結びつけず unmatched_deposits に入れてください。reason にわかること、suggestion に考えられる処理（例：受取利息、取引先への問い合わせ）を書いてください。
- 1つの入金・1つの請求書を、2つの照合で重ねて使わないでください。
- 番号は一覧にあるものだけを使ってください。
- readings には、照合に使った取引先ごとに、名義と比べるためのカタカナの読み（法人格は除く）を入れてください。
- reason は日本語で、40字程度までにしてください。

入金明細（番号, 日付, 入金額, 振込名義）：
{deposits}

未回収の請求書（番号, 取引先, 取引先の読み（あれば）, 請求日, 支払期日, 請求額）：
{invoices}`;

export function buildPrompt(deposits, invoices) {
  const d = deposits.map((x) => `${x.id}, ${x.date || ""}, ${x.amount}, ${x.payer}`).join("\n");
  const v = invoices.map((x) => `${x.id}, ${x.customer}, ${x.kana || ""}, ${x.date || ""}, ${x.due || ""}, ${x.amount}`).join("\n");
  return RECON_PROMPT.replace("{deposits}", d || "（なし）").replace("{invoices}", v || "（なし）");
}

export async function reconcile(deposits, invoices, apiKey, model = DEFAULT_MODEL) {
  if (!apiKey) throw new ReaderError("APIキーが設定されていません。");
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const data = await post({
    model, max_tokens: 8192,
    output_config: { format: { type: "json_schema", schema: RECON_SCHEMA } },
    messages: [{ role: "user", content: buildPrompt(deposits, invoices) }],
  }, apiKey, 180000);
  if (data.stop_reason === "max_tokens") throw new ReaderError("照合結果が長すぎて途中で切れました。明細を分けて試してください。");
  const parsed = parseJsonText(data);
  if (!parsed || !Array.isArray(parsed.matches)) throw new ReaderError("照合結果を取り出せませんでした。もう一度試してください。");
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  return { result: parsed, model: data.model || model, usage: data.usage || {}, seconds: Math.round((now - t0) / 100) / 10 };
}
