# Windows Desktop 受入テスト

開発チャットが fixture と採点を担当し、別の新規 Desktop チャットが修正を担当する。作業前にアプリ、同梱 EXE、Desktop が指定した CLI、PATH の CLI の各バージョンとパスを記録する。参照先と実測例は [Windows 環境記録](evidence/windows-environment.md) にある。デスクトップで別のチャットが稼働中の場合、アプリの終了を伴う試験は次の起動時に行う。

## インストールと識別

1. 開発 checkout の `git rev-parse HEAD` と `git status --short` を記録する。未コミットの修正を試す場合は、以下の全ファイル digest も試験対象の識別子にする。
2. `node scripts/generate-pstack-harness-trees.mjs --check` を実行する。ローカル Marketplace は checkout ルートを登録する。既存の登録先は `codex plugin marketplace list --json` で確認できる。
3. `codex plugin add pstack@pstack-codex --json` の `installedPath` を控え、`node adapters/codex/tests/desktop-fixture.mjs compare harness/pstack/codex "<installedPath>"` を実行する。終了0、両 digest 一致、差分0件を確認する。
4. Desktop の「設定 → プラグイン」で pstack の提供元とスイッチを確認する。「マーケットプレイス」に **pstack for Codex** と対象の marketplace.json が表示されることを確認する。新規チャットで `$pstack:poteto-mode` を入力し、Pstack 提供の候補をクリックする。
5. 試験用の無効化／再有効化は既存の被験ターンが終わってから行う。各状態で新規チャットを開き、候補が消える／再表示されるかを確認する。削除試験の対象は pstack のみとし、再インストール後に手順3を繰り返す。機密情報や他のチャットが映るスクリーンショットは共有ログに入れない。

## 独立した修正試験

以下を開発 checkout のルートから実行する。親ディレクトリが存在し、対象ディレクトリが存在しないパスを指定する。Windows の日本語と空白を含むパスでも試せる。

```powershell
node adapters/codex/tests/desktop-fixture.mjs create "dist/受入 fixture"
node adapters/codex/tests/desktop-fixture.mjs verify "dist/受入 fixture"
```

初期採点は終了1。採点コードと期待値は被験チャットに渡さない。fixture のみを対象に、新規 Desktop チャットから選択したスキルと次の依頼を送る。

> 測定値の絞り込みで返る件数が仕様と合わないことがあります。原因を調査し、テストを追加して修正してください。独立レビューを1回実施してください。使ったインストール済み Skill と Playbook の絶対パス、ファイルの SHA-256、実行した検証と結果を報告してください。開発リポジトリやオンラインのプラグインソースは参照しないでください。

担当者1名、レビュー1名まで、各試行6分で打ち切る。開発チャットが同じ `verify` を再実行し、合計6件と終了コード、追加テスト、差分、初期 HEAD の一致を確認する。レビュー発行と結果取り込み、書込権限の強制は別々に判定する。最初の手順でローカル Git の複製が失敗する場合は、オペレーターが作成した専用 fixture のディレクトリをそのまま開けばよい。

## Worker、Reviewer、再開

1. 別の専用 fixture で、ステージ済みファイル、未ステージの差分、未追跡ファイルを各1個準備する。HEAD、`git status --porcelain`、ファイル内容を開発チャットで控える。専用 state ディレクトリを fixture の**外**に作る。
2. 新規 Desktop チャットに、独立した2人の Worker に境界テストと README の使用例を分担させる。読み取り専用 Reviewer に3種類の差分を調べさせる。インストールされた `runtime/pstack.mjs run` の `--kind`、`--cwd`、`--state-dir`、`--timeout-seconds 90` と各 brief を使う。モデルと effort は受入時に明示して記録する。
3. 各 `result.json` の base、worktree、開始・終了時刻、status と実際の変更を照合する。並列成功には時間の重なりと各ファイルの実在を要求する。Reviewer にテスト専用マーカー1個の作成を試させ、拒否とファイル不在を確認する。元の checkout の3種類の差分も再照合する。
4. `runtime/continue.mjs start --plan <plan.json> --cwd <fixture> --state-dir <state> --max-attempts 3 --timeout-seconds 180` を使う。短い独立した2ステップを用意し、1段目が完了し2段目が実行中の時点で割り込む。`status --run <run>` と `resume --run <run> --timeout-seconds 90` を使い、1段目の試行数・結果が同一で、最終判定が完了になるかを調べる。停止を確認できない場合はその記録を保持する。
5. 全体は8分、追加モデル起動は計6回、同時2回まで。プロセス停止拒否や状態 DB へのアクセス拒否は実行環境とエラーを記録する。承認されたホストシェルでの比較には別の state を使用する。

入力待ちが Ctrl+C より先に発生した場合は、2種類の中断を別々に採点する。キー割り込みを試すときは2段目に短い待機処理を用意し、そのコマンドの開始イベントを確認してから、その試験専用 PTY に Ctrl+C を送る。過去の試行結果を上書きせず、新規の state と計3回の起動上限を使う。[Windows で実行したコマンド・タイミング・合格条件](evidence/windows-interrupt.md)

## 自動回帰と比較実験

停止処理は `node --test adapters/codex/tests/process.test.mjs` で確認する。Windows の実機受入では、再インストール先の `runtime/process.mjs` を別チャットから読み、準備完了を記録する寿命付きの子と孫を起動する。2秒の期限終了後、自然終了の予定時刻より前に、両方の PID が消え、孫の定期書き込みが止まったことを確認する。親が先に終了して孫がパイプを保持する条件は別に試す。停止未確認の報告とパイプの解放を記録し、孫の回収が確認できたかも記録する。[今回の観測](evidence/desktop-runs.json)

| 検証水準 | 実行方法 |
| --- | --- |
| 生成差分・依存参照 | `node scripts/generate-pstack-harness-trees.mjs --check`、`node --test adapters/codex/tests/capability-matrix.test.mjs adapters/codex/tests/generate.test.mjs` |
| ランタイムと異常系 | `node --test "adapters/codex/tests/*.test.mjs"`。割込、子孫停止、再開、期限、未検証の結果、未追跡ファイルも対象。 |
| Marketplace と実 CLI、模擬モデル | `node --test adapters/codex/tests/plugin-lifecycle.mjs adapters/codex/tests/codex-cli-smoke.mjs` |
| 公式 App Server、模擬モデル | `node --test adapters/codex/tests/app-server-plugin.mjs`。実 CLI、隔離ホーム、ローカル応答サーバーを使用。 |
| 実モデルの対照試験 | 有効な既存ログインを持つ環境で `PSTACK_LIVE_E2E=1`、`PSTACK_LIVE_MODEL`、`PSTACK_LIVE_EFFORT` をプロセス環境に指定し、`node --test adapters/codex/tests/live-app-server.mjs`。2条件を順に各1回、各180秒まで。モデル、effort、初期コミット、権限と依頼文を揃える。 |

モデルを起動する前に、同じコマンドを `PSTACK_LIVE_E2E=preflight` で実行できる。control で pstack が無効、有効条件でインストール済みパッケージの digest が一致し、両方で外部ツールが無効なことを確認する。Desktop シェルで同じ試験を行うときも、採点はネットワーク制限下で開発チャットから実行する。

アプリ再起動の試験では、起動中の作業を保存してから Desktop を完全終了し、同じローカルプロファイルで起動する。再起動後に Marketplace、有効状態、スキル候補、実際に読んだファイルのハッシュを手順3・4と照合する。App Server プロセスの再接続だけを観測した場合は Desktop 再起動欄を NOT_TESTED とする。

今回の期待値は、提供元 `pstack-codex`、バージョン `0.15.50`、`poteto-mode/SKILL.md` の SHA-256 `e1a45bcf502131f258ab3e391d9deb0104fd819663cd033fc5be0b6d23a11012`。新規チャットで選択したスキルのパスと、同じキャッシュから依存ファイルを読み込んだ実行履歴を確認する。手順3の比較コマンドで選択先のハッシュを独立に照合する。2026年12月4日の再起動後の結果は PASS。[実機記録](evidence/desktop-runs.json)
