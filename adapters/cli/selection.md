# タスクに応じて読むスキルを選ぶ

[select.mjs](select.mjs) は Node.js 22 以降で動く任意の起動用スクリプト。既存の [インストーラー](README.md) で導入したホストを使う。スクリプトは管理対象の current の外に保存する。従来版のアーカイブと既存の CLI 設定は変更しない。

リポジトリのルートから次のように使う。最初のコマンドは送信する指示をローカルで表示する。`--run` を付けると、指定したホストの対話セッションにその指示を渡す。タスクには CLI の引数や履歴に残ってもよい内容だけを書く。

```sh
node adapters/cli/select.mjs codex "再送されたイベントが二重計上される原因を調べる"
node adapters/cli/select.mjs --run codex "再送されたイベントが二重計上される原因を調べる"
```

ホスト名は `codex`、`claude-code`、`antigravity` のいずれか。既定の参照先は `~/.pstack-cli/current`。別の prefix で導入した場合は最後にその配下の `current` を指定する。`--run` はそこにある install.mjs を実行するため、信頼できる導入先だけを指定する。通常の起動方法に戻すには select.mjs を経由せずに起動する。

## 読み込む範囲

ホスト別アダプターを読み、次の 6 候補から担当作業に最も近い 1 件を選ぶようモデルに指示する。合う候補がなければ省略できる。スクリプトが渡すのはファイルの場所と短い用途一覧で、スキル本文は選んだモデルが必要に応じて読む。

| 作業 | スキル |
| --- | --- |
| 外部入力の検証 | principle-boundary-discipline |
| 再送・重複処理 | principle-make-operations-idempotent |
| 状態遷移 | principle-model-the-domain |
| 移行手順 | principle-sequence-verifiable-units |
| 共有状態の競合 | principle-separate-before-serializing-shared-state |
| 統合後の確認 | principle-prove-it-works |

読み取りの上限はモデルへの指示。通常のセッションではプラグインの自動検出や追加の読み取りが起こり得る。アクセス権や委譲権限は変更しない。元の資料を読むために許可が必要な場合は、パスと読み取り範囲を確認する。

[比較結果](results/selection.md) と [検証手順](../../scripts/pstack-eval/README.md#selective-loading-and-handoffs) を参照。
