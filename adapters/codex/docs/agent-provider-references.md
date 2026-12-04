# 外部エージェント連携の設計根拠

## 調査した実装

| 実装 | 固定コミットとライセンス | 確認した箇所 |
| --- | --- | --- |
| Cursor Pstack | `43fc4fd50d73f4f32cca95cf8563a4c7b24b80c9`、MIT | [上流 Pstack](https://github.com/cursor/plugins/tree/43fc4fd50d73f4f32cca95cf8563a4c7b24b80c9/pstack) の役割とモデル設定、`arena` の候補と評価者、`interrogate` の独立レビュー、`swarm` の作業分担、`architect` の設計比較、`poteto-mode` の Playbook 選択。コミットと入力 digest は [上流ロック](../upstream.lock.json) に記録。 |
| adversarial-peers | `42dda97e96f590191fee673abcf0f927e85529a6`、[Apache-2.0](https://github.com/wywwzjj/adversarial-peers/blob/42dda97e96f590191fee673abcf0f927e85529a6/LICENSE) | [Claude Skill とラッパー](https://github.com/wywwzjj/adversarial-peers/tree/42dda97e96f590191fee673abcf0f927e85529a6/plugins/cc-peer/skills/claude)、[Antigravity Skill とラッパー](https://github.com/wywwzjj/adversarial-peers/tree/42dda97e96f590191fee673abcf0f927e85529a6/plugins/agy-peer/skills/agy)、[共通契約とストリームの異常系試験](https://github.com/wywwzjj/adversarial-peers/tree/42dda97e96f590191fee673abcf0f927e85529a6/tests)。 |
| cc-plugin-codex | `244b83a4c8dd33edbc78a49478b0fba21688c755`、[プラグイン manifest](https://github.com/andiradulescu/cc-plugin-codex/blob/244b83a4c8dd33edbc78a49478b0fba21688c755/plugins/claude-code/.codex-plugin/plugin.json) は MIT と記載。ルートにライセンス本文は見つからなかった。 | [Skill、ブリッジ、CLI モジュール](https://github.com/andiradulescu/cc-plugin-codex/tree/244b83a4c8dd33edbc78a49478b0fba21688c755/plugins/claude-code/skills/claude-code-bridge)、[ローカル Marketplace の登録](https://github.com/andiradulescu/cc-plugin-codex/blob/244b83a4c8dd33edbc78a49478b0fba21688c755/scripts/install-local.mjs)、[ブリッジとインストールの試験](https://github.com/andiradulescu/cc-plugin-codex/tree/244b83a4c8dd33edbc78a49478b0fba21688c755/tests)。 |

外部参照実装のコードは転用していない。
Cursor Pstack 由来の Skill と Playbook は既存の生成元とライセンスで管理する。

## 実装と検証の記録

| Phase | 判定条件と実施内容 |
| --- | --- |
| 0 | 上流の固定入力と外部 CLI の契約を照合。従来版の Windows で Git checkout filter がサンドボックスに拒否される条件を再現した。 |
| 1–3 | 共通のルーティングと実行記録を設け、Codex の従来の起動経路を維持した。Claude JSON と Antigravity JSONL を模擬 CLI で検証した。 |
| 4–5 | 明示スコープ、公式認証の事前診断、権限制限、期限、予算、再開の記録を統合した。起動前後の失敗と、中断時の再送防止を試験した。 |
| 6–7 | Arena、Interrogate、Swarm、Architect と Poteto の Playbook を共通実行へ接続した。模擬 CLI で差分統合、スナップショット一致、モデル提供元の照合を試験した。 |
| 8 | 生成差分、スキルの起動方針、隔離インストール、全ファイルの digest を確認した。 |
| 9 | Windows で公式 CLI の検出と診断を実行した。Desktop の使用中のプロファイル、実モデル、3条件の比較は未確認。 |
| 10 | 独立レビューで、引用符付き JSON の秘密情報、同一ベンダーの評価、Codex のスコープ、再開コマンドを確認し、指摘を実装と試験に反映した。 |

変更元は `adapters/codex` に置く。

- ルーティングと実行の追加は `runtime/agent-config.mjs`、`agent-providers.mjs`、`agent-scope.mjs`、`agent-run.mjs`、`agent-batch.mjs`、`agent-result.schema.json`。
- 既存実行との接続は `runtime/pstack.mjs`、`codex-session.mjs`、`common.mjs`、`continue.mjs`、`doctor.mjs`、`process.mjs`、`worktree.mjs`。
- 配布とルーティングは `generate.mjs`、`workflow-overrides.mjs`、`skills/delegate/SKILL.md`、`docs/harness/codex.md`。
- 仕様と受入記録は `README.md`、`examples/multi-provider.md`、`docs/capability-matrix.json`、`docs/agent-provider-references.md`、`docs/desktop-acceptance-test.md`、`docs/desktop-compatibility-report.md`。
- 回帰試験は `tests/agent-providers.test.mjs`、`capability-matrix.test.mjs`、`generate.test.mjs`、`plugin-lifecycle.mjs`、`runtime.test.mjs`。

`harness/pstack/codex` の manifest、ランタイム、スキル、Playbook、ガイド、利用例は、`scripts/generate-pstack-harness-trees.mjs` の生成結果である。

## 採用した設計

| 判断 | 根拠と検証条件 |
| --- | --- |
| 外部 CLI の入出力をプロバイダーごとに分離し、実行記録とプロセス停止を共有する。 | CLI ごとに Skill とラッパーを置く adversarial-peers の構成では、呼び出し回数、期限、成果物を横断して扱う責務が呼び出し元に残る。Pstack の既存ランナーを使えば、Codex の起動と外部 CLI の起動を共通の記録から追える。プロバイダーを無効にした場合も既存コマンドで検証する。 |
| Claude Code に UTF-8 の標準入力で本文を送り、JSON 結果から `result`、`session_id`、エラーと使用量を読む。 | 参照実装の両方が標準入力を使う。本文を引数にすると Windows のコマンド長制限を受ける。`cc-plugin-codex` の試験は長文入力中に CLI が終了する条件と、終了コード 0 で `is_error` が返る条件を含む。モデル名を報告するときは `modelUsage` の観測値と要求値を区別する。[Claude Code CLI リファレンス](https://code.claude.com/docs/en/cli-reference) |
| Antigravity の再開は、起動した同じプロセスの初期化イベントで照合してから本文を送る。 | `agy-ask.py` では無効な指定から別 ID が発行された場合に標準入力が空であることを試験する。最終結果の ID も照合すると、本文送信後に不一致が起きた試行を再送せずに記録できる。`--continue` による直近セッションの選択は、並列実行時に対象が一意に定まらない。欠落した初期化、途中 EOF、末尾の不正な JSONL、先に閉じた標準入力も試験対象にする。[Antigravity の headless プロトコル](https://antigravity.google/docs/cli/headless/) |
| 認証は公式 CLI に委ね、実行前の診断とモデル試験を分ける。 | Claude Code は `auth status` の結果を解釈できる。Antigravity 1.5.23 のヘルプは `usage --json` をアカウントのクォータ取得として掲載しており、専用の `auth status` は掲げていない。`--version` や `--help` の成功から認証済みと判断しない。[Claude Code の認証コマンド](https://code.claude.com/docs/en/cli-reference#cli-commands)、[Antigravity の認証](https://antigravity.google/docs/install?tab=cli) |
| 外部送信を承認されたファイルに絞り、外部 Worker の作業結果を親が検査する。 | worktree は編集場所を分ける。外部ツールから見えるファイルを制限するには、対象の抽出と専用ディレクトリが必要になる。外部出力は未検証の提案として扱い、本体の checkout に反映する段階で親が差分とテスト結果を確認する。参照 Skill の依頼文による編集制限は、強制 read-only の証拠には使えない。[Antigravity の権限](https://antigravity.google/docs/permissions/?tab=cli)、[Claude Code の制限モード](https://code.claude.com/docs/en/cli-reference#cli-flags) |

`cc-plugin-codex` は `CODEX_SANDBOX` があるとホスト実行を要求する。
このアダプターでは、Desktop の通常権限で試した結果と、利用者が標準の承認経路で許可した結果を別の試行として記録する。
無制限の出力取り込み、認証情報のコピー、権限確認を省くオプションは参照実装から取り込まない。

## CLI とホストの制約

Claude Code 2.1.336 の `--help` で `--restricted`、`--safe-mode`、`--strict-mcp-config`、`--tools`、`--permission-mode`、`--resume` を確認した。
`--safe-mode` は保存済みの認証を利用できる。
`--bare` は保存済みの OAuth 認証を利用できず、Claude Code の管理ポリシーが適用する設定とフックは安全モードでも動く場合がある。[Claude Code CLI リファレンス](https://code.claude.com/docs/en/cli-reference)

Antigravity 1.5.23 の `--help` で `--conversation`、`--input-format`、`--output-format`、`--model`、`--effort`、`--settings` を確認した。
`init.model` は `--model` を指定した場合だけ記録される。
対話での承認が必要な操作は headless 実行中に拒否されても、ターンは継続して終了コード 0 を返す場合がある。
端末サンドボックスは対応環境で端末コマンドに適用され、ワークスペース内の全操作の read-only を保証する機能ではない。
グローバルおよびプラグインのフックは別の設定から読み込まれる。[headless の権限](https://antigravity.google/docs/cli/headless/#permissions-in-headless-mode)、[CLI の起動オプション](https://antigravity.google/docs/cli/reference/)、[フックの設定](https://antigravity.google/docs/hooks)

Antigravity は Gemini に加え、パートナーのモデルを提供する。
モデル提供元を分ける試験では、使用可能な Gemini モデルを `agy` に明示し、結果の実モデルを毎回確認する。
実モデルを特定できない場合は、CLI の違いのみを確認済みとする。[Antigravity のモデル一覧](https://antigravity.google/docs/models)

Windows では Claude Code のネイティブ版と WinGet 版、Antigravity の `%LOCALAPPDATA%\agy\bin\agy.exe` を PATH から確認した。
WSL の実行ファイルと認証は、その WSL 環境で個別に確認する。
インストール結果の確認には Marketplace の登録情報と、Desktop が実際に読むキャッシュの digest を使う。[Claude Code のセットアップ](https://code.claude.com/docs/en/overview)、[Antigravity のセットアップ](https://antigravity.google/docs/cli-getting-started?tab=cli)、[Desktop 受入手順](desktop-acceptance-test.md)
