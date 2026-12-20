# 委譲結果の受け渡しと再調査

Codex 版の `runtime/pstack.mjs run` に `--handoff` を足すと、標準出力の
`response` と `report.summary` の代わりに `handoff` を返す。保存済みの実行記録は従来形式を保つ。
フラグを省略すると標準出力も従来形式になる。

```js
import { readHandoff } from './runtime/handoff.mjs'
import { repairLoop, redactSnapshotReference } from './runtime/repair.mjs'

const result = await repairLoop({
  initial, verify, revise, maxRounds: 3,
  sections: ['changes'],
  async investigate({ source, feedback, round, instructions }) {
    const run = await authorizedReview({ source, feedback, round, instructions })
    if (run.status !== 'complete') throw Error('Review incomplete')
    const receipt = await readLocalReceipt(run.artifacts.result)
    const text = redactSnapshotReference(readHandoff(run.handoff), receipt)
    return screenForSharing(text)
  }
})
```

- 呼び出し元が権限、共有範囲、回数、隔離した検証環境を管理する。
  上の `authorizedReview`、`readLocalReceipt`、`screenForSharing` は呼び出し元で実装する。
  同じ完了記録の回答と一致する場合のみ、本文中の `snapshot <id>` にある既知の ID を伏せる。
  他の識別子や秘密情報は引き続き検査し、共有できない場合は送信前に停止する。
  実例は [invoke.mjs](invoke.mjs) と [run.mjs](../adaptive/run.mjs)。
- 形式 v2 は `format`、UTF-8 バイト数、SHA-256、0 起点の順序付き `chunks` を持つ。
  既定では長文も 1 件で保持する。転送経路に上限がある場合だけ
  `--handoff --handoff-max-bytes 4096` または `makeHandoff(text, {maxBytes: 4096})` のように指定する。
  最小値は 128。対象はメタデータとエスケープ込みの各断片のコンパクト JSON。
  外側の封筒や標準出力全体に制限がある場合は送信側で断片を個別に転送する。旧 v1 も読み取れる。
  純粋な JSON は `json`、コードフェンス付き JSON を含む自由文は `text` とする。
  `readHandoff` は順序、境界、長さ、ハッシュを検証し、欠落や破損があれば例外を投げる。
  ハッシュだけで送信元の真正性や内容の安全性は保証できない。再共有前に内容を確認する。
- `verify(source)` は全検査の `pass` と公開可能な `feedback` 配列を返す。
  共有を許可した不変条件だけを任意の文字列配列 `publicRequirements` に入れる。
  初回以降の要点を重複なく保持し、各回の `revise` に渡す `advice` の先頭に付ける。
  調査担当の回答は自動で要件に昇格しない。各回、以前の要件も含めて再検査する。
  非公開検査だけが失敗した場合は空配列を返す。公開失敗があれば調査し、
  `revise({ source, feedback, round, advice })` が返した新しい全文を再検査する。
  `maxRounds` は既定 1、範囲 0〜3。回答なし、同じソースの再出現、公開結果の停滞でも止まる。
  コールバックの例外は伝播する。送信成否不明の場合は自動で再送しない。

## 条件付きの選択読み込み

`policy` は `off` で従来通り全文、`always` で毎回、既定の `conditional` で長文または
再修正後の失敗時に選択する。長文の判定は UTF-8 の回答サイズが
`JSON.stringify({source,feedback})` のサイズを超える場合。`adviceBytes` で切替点を指定できる。
超過した回答も切り捨てない。再失敗時は同じ公開失敗でも、コードが変わっていれば 1 回だけ再調査を許す。

調査担当には `instructions` を渡す。再修正担当に必要な項目は `sections` に
`diagnosis`、`changes`、`tests` の配列か、`({round,feedback}) => ['changes']` のような関数で指定する。
後から別の項目が必要なら保存済みの `response` に `selectAdvice(response, ['tests'])` を適用する。
選択はローカルで全文を検証後に行い、次のモデルの入力だけを削減する。
JSON、JSON のコードフェンス、英語の見出しに対応する。形式不明や必要項目が欠けた場合は全文を渡すので、
共有可否は選択前に確認する。機密情報の除去には使えない。

新しい比較は [条件付き P0 の手順](../adaptive/README.md) を参照。

## 旧 P0 比較の再現手順

外部送信には別途承認と既存の CLI 利用枠が必要。実行用ディレクトリ ROOT は非公開とし、
空コミットだけの Git リポジトリ `repo/`、内容が `[]` の `scope.json`、検証済み PR6 アーカイブの
展開先 `old/`、生成した `harness/pstack/codex/` のコピー `improved/` を置く。
Docker には検査用イメージと既存の gemini 登録が必要。

1. `node scripts/pstack-eval/runtime/run.mjs ROOT plan` で割付と課題を固定し、出力された SHA-256 を DIGEST とする。
2. 実機試験に限り環境変数 `PSTACK_PILOT=1` を設定し、`node scripts/pstack-eval/runtime/run.mjs ROOT LANE DIGEST` を LANE 0〜8 で各 1 回実行する。同じ列を並行起動しない。
3. STOP があれば原因と送信実績を確認する。再開時は保存済みの同一入力を再利用する。
   利用枠拒否の再試行は個別に判断し、元の記録を保持して上限に算入する。
4. `node scripts/pstack-eval/runtime/report.mjs ROOT DIGEST report.json --retest` は保存済みの回答から検査を再実行する。モデル呼び出しはない。生ログ、回答、認証関連のファイルを公開しない。
