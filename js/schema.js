// PC版 reader.py から自動生成（読み取りの形式と指示文を、PC版とそろえるため）
export const RECEIPT_SCHEMA = {
 "type": "object",
 "additionalProperties": false,
 "properties": {
  "store_name": {
   "type": "string",
   "description": "店名（支店名を含む）。印字がなければ空文字"
  },
  "registration_number": {
   "type": "string",
   "description": "登録番号。印字どおり（例: T1234567890123）。印字がなければ空文字"
  },
  "date": {
   "type": "string",
   "description": "取引日。YYYY-MM-DD。和暦は西暦に直す（令和8年=2026年）。印字がなければ空文字"
  },
  "weekday_printed": {
   "type": "string",
   "description": "印字されている曜日（例: 火, TUE）。印字がなければ空文字"
  },
  "time": {
   "type": "string",
   "description": "時刻 HH:MM。印字がなければ空文字"
  },
  "items": {
   "type": "array",
   "description": "品目の行。上から順に。値引の行も含める",
   "items": {
    "type": "object",
    "additionalProperties": false,
    "properties": {
     "name": {
      "type": "string"
     },
     "amount": {
      "type": [
       "integer",
       "null"
      ],
      "description": "その行の金額（数量×単価の結果）。値引はマイナス"
     },
     "quantity": {
      "type": [
       "integer",
       "null"
      ],
      "description": "数量の印字があれば。なければ null"
     },
     "reduced_rate_mark": {
      "type": "boolean",
      "description": "この行が軽減税率（8%）の対象として印字されているか。どの印が軽減税率かはレシートの凡例で確かめる"
     }
    },
    "required": [
     "name",
     "amount",
     "quantity",
     "reduced_rate_mark"
    ]
   }
  },
  "adjustments": {
   "type": "array",
   "description": "小計と合計の間にある値引・クーポンなど（品目の行に含まれないもの）。ポイント・商品券・金券・電子マネーなど支払いに使ったものは含めない",
   "items": {
    "type": "object",
    "additionalProperties": false,
    "properties": {
     "name": {
      "type": "string"
     },
     "amount": {
      "type": [
       "integer",
       "null"
      ],
      "description": "円単位の整数。読めない・印字がない場合は null"
     }
    },
    "required": [
     "name",
     "amount"
    ]
   }
  },
  "item_count_printed": {
   "type": [
    "integer",
    "null"
   ],
   "description": "「点数」「買上点数」などの印字"
  },
  "subtotal": {
   "type": [
    "integer",
    "null"
   ],
   "description": "円単位の整数。読めない・印字がない場合は null"
  },
  "tax_mode": {
   "type": "string",
   "enum": [
    "inclusive",
    "exclusive",
    "unknown"
   ],
   "description": "内税（税込価格）なら inclusive、外税（税抜価格＋消費税）なら exclusive"
  },
  "tax_lines": {
   "type": "array",
   "description": "税率ごとの欄（例: 8%対象 ¥302 内消費税 ¥22）",
   "items": {
    "type": "object",
    "additionalProperties": false,
    "properties": {
     "rate": {
      "type": "integer",
      "description": "8 または 10"
     },
     "taxable_amount": {
      "type": [
       "integer",
       "null"
      ],
      "description": "対象額。印字どおり"
     },
     "tax_amount": {
      "type": [
       "integer",
       "null"
      ],
      "description": "消費税額。印字どおり"
     }
    },
    "required": [
     "rate",
     "taxable_amount",
     "tax_amount"
    ]
   }
  },
  "total": {
   "type": [
    "integer",
    "null"
   ],
   "description": "合計（支払うべき金額）"
  },
  "paid": {
   "type": [
    "integer",
    "null"
   ],
   "description": "お預り"
  },
  "change": {
   "type": [
    "integer",
    "null"
   ],
   "description": "お釣り"
  },
  "payment_method": {
   "type": "string",
   "description": "現金、クレジット、交通系IC など。印字がなければ空文字"
  },
  "unreadable_fields": {
   "type": "array",
   "items": {
    "type": "string"
   },
   "description": "はっきり読めなかった項目。例: \"total\", \"items[2].amount\", \"tax_lines[0].tax_amount\""
  }
 },
 "required": [
  "store_name",
  "registration_number",
  "date",
  "weekday_printed",
  "time",
  "items",
  "adjustments",
  "item_count_printed",
  "subtotal",
  "tax_mode",
  "tax_lines",
  "total",
  "paid",
  "change",
  "payment_method",
  "unreadable_fields"
 ]
};
export const PROMPT = "この画像は日本の領収書（レシート）です。印字されている内容を、指定の形式（JSON）で記録してください。\n\n大事なルール:\n- 印字されている文字・数字を、見えたとおりに写してください。\n- 自分で計算したり、合計が合うように数字を直したりしないでください。数字どうしが合っていなくても、印字どおりに記録します。\n- 印字がない項目は、数字なら null、文字なら空文字にしてください。推測で埋めないでください。\n- 読みにくい文字は一番それらしい値を入れ、その項目を unreadable_fields に入れてください。\n- 金額は円単位の整数で（「¥1,234」→ 1234）。値引の行はマイナスにします。\n- 軽減税率（8%）の対象として印字されている行は reduced_rate_mark を true にします。\n  どの印が軽減税率を表すかは店によって違います。印を見る前に、レシートの凡例（例：「※印は軽減税率対象商品です」\n  「軽は軽減税率対象」）と、税率ごとの欄（8%対象・10%対象）を確かめてください。\n  - 凡例があるときは、凡例の印だけを軽減税率の印とみなします（凡例が「軽」なら、ほかの「※」や「*」は違います）。\n  - 税率ごとの欄に10%しかない（8%の対象額がない、または0円）レシートでは、すべての行を false にします。\n    金額の後ろの「*」などが付いていても、軽減税率の印ではありません。\n  - 値引の行は、値引の対象になった品目と同じにします（軽減税率の品目の値引なら true）。\n- 品名の中の「10個入」「2コ」「3P」「500ml」などは商品の内容量です。quantity にはしません。\n  買った数として印字されているもの（「2コ×単78」「@128×3」「×2」「2個 @250」「数量 2」など）は quantity に入れます。\n- 値引の記録のしかた:\n  - 品目の並びの中（小計より上）にある値引は items のマイナスの行に、小計と合計の間にある値引だけを adjustments に入れます。\n  - 品目の金額がすでに値引後（例：「単380 割引30% -114 / 266 2個 532」）なら、値引を別の行として重ねて記録しません。\n  - 「値引合計」「割引計」のように、値引を集計しただけの行は記録しません。\n- ポイント・商品券・金券・クーポン券・電子マネーなど、支払いに使ったものは adjustments に入れません。\n  total はそれらを使う前の「合計」です（「差引合計」「お支払い金額」ではありません）。\n- paid（お預り）は現金で受け取った額です。電子マネーの残高（「Edy預り」「残高」など）は入れません。\n- tax_lines の税額は、その税率の行に印字された額だけを入れます。別の税率の税額をコピーしません\n  （例：10%対象が ¥5 で税額の印字がなければ、10%の行の tax_amount は null）。\n- 税率が印字されていない消費税（「外税 ¥160」「(うち消費税 ¥265)」など）も、tax_lines に1行入れます。\n  rate は品目の印などから判断し（軽減税率の品目がなければ 10）、対象額の印字がなければ null にします。\n- 手書きの金額の頭にある「¥」「￥」は数字ではありません（「7」や「Y」と読まないでください）。\n- 個人のカード番号や会員番号は記録しないでください。";
export const ACCOUNT_SCHEMA = {
 "type": "object",
 "additionalProperties": false,
 "properties": {
  "items": {
   "type": "array",
   "items": {
    "type": "object",
    "additionalProperties": false,
    "properties": {
     "index": {
      "type": "integer",
      "description": "品目の番号（0から）"
     },
     "account": {
      "type": "string",
      "description": "勘定科目（一覧の中から）"
     },
     "reason": {
      "type": "string",
      "description": "理由（30字以内）"
     },
     "confidence": {
      "type": "string",
      "enum": [
       "high",
       "medium",
       "low"
      ]
     },
     "alternatives": {
      "type": "array",
      "items": {
       "type": "string"
      },
      "description": "用途によっては考えられる別の科目（0〜2個）"
     }
    },
    "required": [
     "index",
     "account",
     "reason",
     "confidence",
     "alternatives"
    ]
   }
  }
 },
 "required": [
  "items"
 ]
};
export const ACCOUNT_PROMPT = "日本の会社の経費精算です。次の領収書の各品目に、勘定科目を一覧から1つずつ提案してください。\n\n店名: {store}\n支払方法: {payment}\n品目:\n{items}\n\n勘定科目の一覧: {accounts}\n\nルール:\n- 必ず一覧の中から選んでください。\n- 値引の行（金額がマイナス）は、値引の対象になった品目と同じ科目にしてください。\n- 飲食物などは用途で科目が変わります（社内打合せ→会議費、取引先の接待→交際費、従業員向け→福利厚生費）。\n  用途が分からないときは一番ありそうな科目を選び、confidence を low にして、ほかの候補を alternatives に入れてください。\n- reason は30字以内の短い日本語で。";
export const DEFAULT_MODEL = "claude-sonnet-5-5";
