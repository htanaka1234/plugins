# 上流 CI とインストール済みスクリプトの実測

2026-12-04 JST。アダプターの基点は `e087b7734db5cfadfee7937396a35834d5bfb7a2`、上流は `43fc4fd50d73f4f32cca95cf8563a4c7b24b80c9`。以下の Windows 検査は Desktop のシェルからキャッシュ内のスクリプトを直接起動した。モデルによる Skill 選択やワークフローの遂行は別の受入項目。

## Linux での上流 CI

Docker Desktop 29.8.0 の `desktop-linux` を使用。公式 Node イメージの参照とローカル ID は `node@sha256:7c400d78797d8cbe3f6bb21d2227b86af4cd24b0014cc9f62ff989cc16de988e`、Node は 22.23.5。コンテナ隔離ヘルパーの `doctor` は終了0、既存の環境定義と fingerprint はなし。上流ソース・モードは基点の `git archive HEAD` から展開した。対象の validator、schema、Marketplace、pstack の入力について HEAD との作業差分は空だった。

同一イメージで `npm install --ignore-scripts --no-save --no-audit --no-fund ajv@8.17.1 ajv-formats@3.0.1 fast-check@4.5.3` を隔離ディレクトリに実行（終了0、8パッケージ）。検証コンテナは `--network none --user node --read-only --cap-drop ALL --security-opt no-new-privileges`。ソースアーカイブと依存を読み取り専用マウントにし、tmpfs に展開した作業コピーに `node_modules` をリンクした。

| 検証 | 判定 | コマンドと観測 |
| --- | --- | --- |
| プラグイン定義 | PASS | `node scripts/validate-plugins.mjs`、終了0、`All plugins validated successfully.` |
| 上流 Skill スクリプト | PASS | `node --disable-warning=ExperimentalWarning --test --test-reporter=spec pstack/skills/*/scripts/test/*.test.ts`、終了0。491件中403合格、88スキップ、失敗0、109.31秒。TLC/Lean 実行を有効にしていない Linux のスキップは合格に含めない。 |

初回は Windows の `git archive` が shebang も CRLF にした。Linux で `/usr/bin/env: 'node\r': No such file or directory` を再現した。再実行では `git -c core.autocrlf=false -c core.eol=lf archive --format=tar -o <tmp>/source-lf.tar HEAD` を使い、fixture の先頭行が LF で終わることを確かめた。さらに、上流の render.test.ts と lean-render.test.ts はテスト中に npm install を実行する。依存キャッシュが空の試行では EAI_AGAIN で失敗した。同じ公式 Node イメージで `npm install --cache /cache --ignore-scripts --no-save --no-audit --no-fund pele@1.9.0 mermaid@11.16.0 jsdom@26.1.0` を実行し、検査コンテナ内の tmpfs へそのキャッシュをコピーした。最終実行は `npm_config_offline=true` と `npm_config_cache=/tmp/npm-cache` を使用した。

## Windows PTY

PASS。初期インストールの `runtime/tty-probe.mjs` を Windows ネイティブ Node 24.15.0 で起動。Desktop シェルの `tty: true` で `PTY_READY` を待って `desktop-検証 42` と CR を送り、`PTY_INPUT "desktop-検証 42"` と終了0を確認した。パイプでは `PTY_UNAVAILABLE` と終了1。RTK の `proxy` で子を起動すると外側が PTY でも同じ終了1になったため、対話の試験は PTY を割り当てた PowerShell から Node を直接起動した。

## Windows TLA+ と図の生成

PASS。Windows x64 の Eclipse Temurin JRE 25.0.5.1+2 をタスク専用のディレクトリへ展開。公式配布 API の SHA-256 `3260a1b9899f30ac80d737daafc053042c525249f52d066101fbf81d78d73f25` と一致した。TLC 1.7.4 の JAR も上流指定の SHA-256 `936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88` と照合した。各子プロセスでのみ `JAVA` と `TLA2TOOLS` を指定した。[Temurin 配布元](https://adoptium.net/temurin/releases/)・[TLC 1.7.4](https://github.com/tlaplus/tlaplus/releases/tag/v1.7.4)

入力は `pstack/skills/statechart/scripts/test/corpus/<case>` から新規ディレクトリにコピーした `.tla` と `.cfg`（二件目は `view.mjs` も使用）。期待出力やリプレイ用の Java スタブはコピーしていない。`<cli>` は `node --disable-warning=ExperimentalWarning <installedPath>/skills/statechart/scripts/statechart.ts`。

| モデルとコマンド | 実測 |
| --- | --- |
| `<cli> DieHard.tla --out result` | 終了1。16状態、96ステップ。NotSolved に6手の反例。TypeOK、NoDeadlock が成立。チャート16状態、58矢印。 |
| `<cli> TwoPhaseFixed.tla --view view.mjs --out result-with-view` | 終了0。56状態、142ステップ。TPTypeOK、TCConsistent、NoDeadlock の3規則が成立。チャート10状態、12矢印。 |

両モデルの `report.md` と `chart.mmd` は改行を LF にそろえた SHA-256 が上流コーパスと一致した。Linux 上流試験には Pele による描画と Mermaid パーサーの検査も含む。Windows での字幕付き動画生成とデコード結果は[依存 Skill の実機試験](dependency-skills.md)に記録した。

## Windows Lean 4

PASS。再インストール後のキャッシュから同じ `statechart.ts` を起動した。Windows 用公式 ZIP（850,624,573 bytes）の SHA-256 は `457698d4e2132243e899ff32178d7ae63c16431d09ed9ad524d859c3581992af` で、公式配布記録と一致。実行用の一時ディレクトリへ展開し、この子プロセスのみ `LEAN_SYSROOT` を指定した。`lean.exe --version` は `4.34.1, x86_64-w64-windows-gnu, commit 5045d0056413266e57c625dcd7c365b10e377c52`。[公式 Lean 4.34.1 配布元](https://github.com/leanprover/lean4/releases/tag/v4.34.1)

入力は `pstack/skills/statechart/scripts/test/lean-corpus/<case>/<case>.lean` だけを専用フォルダへコピー。各ケースに新しい出力フォルダを使った。

| コマンド | 実測 |
| --- | --- |
| `<cli> Clean.lean Clean.main --out result` | 終了0。閉じた証明、3補題、3ブロック。使用公理は標準の Quot.sound と propext。`lemmas.mmd` は533バイト。 |
| `<cli> WithSorry.lean WithSorry.main --out result` | 終了1。直接の sorry と bad_helper 経由の sorry を区別して2経路を報告。使用公理は sorryAx。`lemmas.mmd` は617バイト。 |

## GitHub PR の status-only

初期環境は BLOCKED。Windows の `Get-Command gh` は GitHub CLI を検出、Ubuntu の `/usr/bin/gh --version` は 2.45.0。Windows の PATH、標準の Bun・Scoop・WinGet・npm・mise 格納先と、Ubuntu の PATH、ユーザーのツールとキャッシュ、/opt、/usr/local、/tmp の確認範囲で既存 Bun を検出できなかった。インストール済みの doctor も準備済みの watcher を検出できなかった。

setup は PASS。公式 Windows x64 の Bun 1.3.14 をタスク専用ディレクトリに展開し、公式 SHA-256 `0a0620930b6675d7ba440e81f4e0e00d3cfbe096c4b140d3fff02205e9e18922` を照合。子プロセスに `PSTACK_BUN=<tmp>/bun/bun-windows-x64/bun.exe` を設定し、インストール済みの `node <installedPath>/runtime/watch-pr.mjs setup --state-dir <state>` を実行した。commander 14.0.0 を専用 state にインストールし、終了0。[Bun の公式配布元](https://github.com/oven-sh/bun/releases/tag/bun-v1.3.14)

実 PR の status-only は初回 FAIL、追加1回は PASS。公開 PR に対して `node <installedPath>/runtime/watch-pr.mjs run --cwd <repo> --state-dir <state> -- --owner cursor --repo plugins --pr 1385 --status-only --timeout 60` を起動。初回イベントは RETRY、TIMEOUT（終端データの exitCode は5）。PR head、CI、レビューの行を取得できなかった。既定ポーリング間隔は60秒で、初回の読み取りが失敗した後に次の照会を行う時間が残らなかった。[対象の公開 PR](https://github.com/cursor/plugins/pull/1385)

直接の `gh pr view 1385 --repo cursor/plugins --json number,state,headRefOid,mergeStateStatus` は OPEN/CLEAN、`gh pr checks 1385 --repo cursor/plugins --json name,state,bucket` は validate/SUCCESS/pass、いずれも終了0。既存 watcher の4つの読み取り（PR、チェック、レビュースレッド、過去コミットのチェック履歴）も期限付きと期限なしの両方で成功した。元の API エラーは再現できず、認証設定を変えた事実はない。

追加試行は同じインストール・対象 PR で `--status-only --timeout 35 --interval 2 --max-query-errors 1`。最初の照会で STATUS、実プロセス終了0。head は `fc6b94668f0a82f811c7a7d5c8b2d5932ec73f87`、チェックは validate/SUCCESS、CI は ci-clean、未解決スレッド0件。継続監視、コメント評価や書き込みはこの検査の対象外。

## App Server の履歴圧縮

PASS。Windows のホスト起動承認を使い、認証済み Codex 0.173.0 の stdio App Server で、専用 Git ディレクトリから新規スレッドを1つ作成。モデルは `gpt-6.2-astra`、effort は `low`、サンドボックスは `read-only`、承認は `never`。MCP の有効サーバー0件、他プラグイン・Web 検索・hooks・multi-agent はこのプロセスで無効。ユーザーターン2回、手動圧縮1回、並行度1、全体120秒を上限に実行した。これは実モデルを使った App Server での確認。

1. `skills/list` の結果から有効なインストール済み `pstack:poteto-mode` のパスを取得。`thread/start` で新しいスレッドを作成し、返った ID のみを以降の操作に使う。
2. `turn/start` の入力にこの skill 型の項目と、「新しいランダムな12桁の16進数を含む識別子を覚え、ツールなしで ACK のみ返せ」という本文を付ける。`turn/completed` と ACK を確認。
3. `thread/compact/start` に同じ threadId を渡し、`contextCompaction` の完了と `turn/completed`（completed）を待つ。
4. 同じ ID の `turn/start` に、以前の識別子のみ再掲するよう依頼する。2回目にはスキル項目も識別子も付けない。返答が元のランダム値と完全一致した。両ユーザーターンの完了 item は userMessage と agentMessage 各1件で、ツール使用0件。最後に `thread/archive` で試験スレッドのみアーカイブし、プロセスは終了0。

この観測は1回の明示的な圧縮をまたいだ短いタスク情報の保持を示す。長文 Skill 全文、すべての中間推論、任意の長さの履歴を保持するかは NOT_TESTED。
