# pstack Codex移植 実装レビュー

Dec 5, 2026 · @Hiroaki Tanaka

## 概要

pstack と依存スキル（deslop、control-cli、control-ui）のCodex移植は良好で、マージを止める問題はありません。直したほうがよい点は、中程度が3件、軽微が6件です。

- **対象:** htanaka1234/plugins の `main`、コミット `4b0a343`（2026-12-05 01:13 JST、「Handle Antigravity denials and reported models」）
- **上流の固定点:** cursor/plugins `eae858f`。pstack 0.15.51、cursor-team-kit 1.2.0
- **範囲:** `adapters/codex/`（生成スクリプト、置換ルール、ランタイム、テスト）、生成物 `harness/pstack/codex/`、`scripts/` の生成まわり
- **範囲外:** Windows専用経路の実機確認、Antigravity の実CLI、実モデルでの実行

## 検証方法と結果

テストはすべて通り、上流ソースとの不一致もありませんでした。偽のCodex CLIを使った追試で、指摘M1とL1を再現しました。

| 検証 | 方法 | 結果 |
| --- | --- | --- |
| アダプターの単体テスト | `node --test "adapters/codex/tests/*.test.mjs"`（Linux、Node 22.23.5） | 114件中109件合格、失敗0件。スキップ5件はすべてWindows専用 |
| 実Codex CLIの統合テスト | Codex CLI 0.169.0 で `plugin-lifecycle`、`codex-cli-smoke`、`app-server-plugin` | 3件すべて合格 |
| 生成物のドリフト | `node scripts/generate-pstack-harness-trees.mjs --check` | 最新 |
| プラグイン定義 | `node scripts/validate-plugins.mjs` | 合格 |
| 上流ドキュメントの整合 | `node scripts/check-pstack-docs.mjs` | 問題0件 |
| 上流との一致 | cursor/plugins `eae858f` を取得してdiff | `pstack/`、同梱3スキル、LICENSE、manifestがバイト一致。claude-codeツリーも同一 |
| Claude Codeのフラグ | Claude Code 2.1.337 の `--help` | 必須の14フラグと `--model`、`--effort` がすべて存在 |
| 環境診断 | `runtime/doctor.mjs --cwd .` | 未ログインのCodexを除き、想定どおりの判定 |
| 実動作の追試 | `PSTACK_CODEX` に偽のCLIを指定し、レビュー、worker、2段階の継続計画を実行 | すべて正常終了 |

pstack本体のスクリプトテスト（statechartなど）は上流のコードなので、評価の対象外としました。

## 指摘一覧

先に直すべきなのはM1〜M3です。M1とM2は利用者が日常的に出会う問題で、M3は利用者の期待を誤らせます。パスは `adapters/codex/` からの相対です。

| ID | 重大度 | 対象 | 要約 | 対応状況 |
| --- | --- | --- | --- | --- |
| M1 | 中 | `runtime/pstack.mjs`、`runtime/worktree.mjs` | レビューとworkerのworktreeが削除されず、溜まり続ける | 未着手 |
| M2 | 中 | `runtime/agent-scope.mjs`、`runtime/agent-providers.mjs` | 外部共有の制限が文書になく、秘密情報検出の誤検知が多い | 未着手 |
| M3 | 中 | `README.md` | Antigravityと厳密なベンダー判定を、実際より使えるように書いている | 未着手 |
| L1 | 低 | `runtime/process.mjs` | POSIXで、成功終了時に子孫プロセスを止めない | 未着手 |
| L2 | 低 | `skills/gemini-browser/SKILL.md`、`runtime/gemini-browser.mjs` | 中継役のモデルが `gpt-6.2-sol` に固定されている | 未着手 |
| L3 | 低 | 生成物 `skills/poteto-mode/SKILL.md` | 8,000バイトの上限まで残り159バイト | 未着手 |
| L4 | 低 | `scripts/generate-pstack-harness-trees.mjs` | Codexの生成が、Claude Codeツリーの生成と結合している | 未着手 |
| L5 | 低 | `runtime/codex-session.mjs`、`runtime/agent-config.mjs` | 再帰的な委任の防止が、環境変数だけに頼っている | 未着手 |
| L6 | 低 | `README.md`、`workflow-overrides.mjs` ほか | 文書と同梱物に細かい不整合がある | 未着手 |

## 中程度の指摘

### M1. worktreeが削除されず溜まり続ける

`pstack.mjs run` は実行のたびにフルcheckoutを作り、利用者のリポジトリにworktreeとして登録したまま残します。`runCodex` にも `addReviewWorktree` にも、実行後に削除する処理がありません。

- **再現:** 偽のCodexでレビューを3回実行すると、`git worktree list` が3件（`review-*/worktree`、detached HEAD）増えた。workerでも同じ。
- **影響:** 大きなリポジトリでは、1回ごとにcheckout1つ分のディスクを使う。arenaやinterrogateのバッチでは候補の数だけ増える。`pstack.mjs worktrees` は一覧を出すだけで、片付けは1件ずつ手作業になる。状態ディレクトリを手で消すと、`git worktree prune` を実行するまで登録が残る。
- **修正案（方針決定：レビュー用worktreeは実行後に自動削除する）:**
  1. レビュー用worktreeは、`result.json` と差分を保存した後に `git worktree remove` で自動削除する。読み取り専用のスナップショットなので、残す価値は小さい。

     削除できなかったとき（未追跡ファイルが残った場合など）はworktreeを残し、理由を `result.json` に記録する。調査用に残したい場合に備えて `--keep-worktree` を用意する。
  2. `pstack.mjs cleanup [--older-than <日数>] [--dry-run]` を追加する。worker・継続計画の完了済みrunと自動削除に失敗したrunのうち、変更がなく実行中でもないもののworktreeを非強制で削除し、最後に `git worktree prune` を実行する。
  3. 継続計画（`continue.mjs`）のworktreeは再開に必要なので、完了したrunだけを削除の対象にする。

### M2. 外部共有の制限が文書になく、秘密情報検出の誤検知が多い

外部プロバイダにファイルを共有するときは、ファイル名と内容の両方が強く制限されます。その規則はREADMEに書かれていません。加えて内容の検査が、ごく普通のコードを認証情報と判定します。

- **内容の誤検知（`agent-providers.mjs:283` の `secretPattern`）:** 次の行はすべて検出され、実行全体が `scope-rejected` で止まる。
  - `const secret = process.env.SESSION_SECRET;`
  - `apiKey: config.apiKeyValue,`
  - `accessToken = response.data.token;`
- **ファイル名による拒否（`agent-scope.mjs:10-20`）:** `.github/workflows/ci.yml`、Next.js の `app/(auth)/login/page.tsx`、`src/secrets.ts`、`src/credentials-form.tsx`、どの階層の `AGENTS.md` も拒否される。ドットで始まるパスと丸括弧を含むパスは一律に対象外になる。
- **文書にない上限:** 最大64ファイル、1ファイル128KiB、合計512KiB、UTF-8テキストのみ。
- **workerでの無駄:** workerの差分は、モデルの実行が終わった後に `scopedDiff`（`agent-scope.mjs:141-167`）で検査される。ここで検出されると差分全体が捨てられ、呼び出し回数だけを消費する。
- **修正案:**
  1. READMEの External agents 節に、上限と拒否されるパスの規則を書く。
  2. 代入形式の検出は、右辺が引用符付きの文字列か高エントロピーの値のときだけにする。`process.env.*` や `a.b.c` のようなメンバー参照は対象から外す。
  3. 拒否したときは、ファイル名・行番号・当たった規則を返す。
  4. `.env` などを守る意図は妥当だが、ドットで始まるパスと丸括弧を含むパスを名前だけで一律に拒否するのは見直す。ファイル名の拒否は既知の秘密ファイルに絞り、残りは内容の検査に任せる。

### M3. READMEがAntigravityと厳密なベンダー判定を実際より使えるように書いている

READMEのプロバイダ能力表と互換性表は、Antigravityと厳密なクロスベンダー判定を使えるものとして示しています。一方、リポジトリ内の `docs/desktop-compatibility-report.md` は、どちらもまだ達成できていないと記録しています。

- **Antigravityの実態:** 初期化イベントが `run_command` を含むツール60件を報告するので、アダプターは依頼文を送る前に止まる。レポートでは、実モデルでの応答と再開は未確認、送信の再開は保留中となっている。
- **厳密判定が成立しない理由:** Codex CLI 0.169と0.173は `exec --json` のイベントに使用モデルを出さないので、Codexの結果は `actualVendor` が常に `null` になる。このため `hasDistinctProviderVendors`（`agent-batch.mjs:90`）の条件を満たせない。agyも送信前に止まるので、今の環境では `requireDistinctProviders` を満たせる組み合わせがない。
- **今でも成り立つ経路:** Codexが作者でClaude Codeが審査役になる組み合わせは、ベンダーの除外条件を満たす。
- **修正案:** External agents 節の冒頭と2つの表に、Antigravityは現在「初期化の検査で送信前に止まる試験段階」だと書く。厳密なゲートには、使用モデルを報告する非Codexのベンダーが2つ必要なことも明記し、追跡用の Issue #1 へリンクする。

## 軽微な指摘

### L1. POSIXで、成功終了時に子孫プロセスを止めない

`runManagedProcess`（`process.mjs:110-118`）は、終了コードが0以外かシグナル終了のときだけプロセスグループを停止します。偽のCLIからバックグラウンドで `sleep` を起動させると、実行が正常に終わった後もその `sleep` が残りました。

- **影響:** workerが起動したdevサーバーやwatcherが残り、worktreeを使い続ける。
- **修正案:** 子プロセスはすでに `detached: true` で独立したグループになっているので、終了コード0でもグループにSIGTERMを送り、猶予の後にSIGKILLを送る。Windowsはルートが終了済みだと子孫を特定できないため、現状どおり記録だけにとどめる。

### L2. 中継役のモデルが `gpt-6.2-sol` に固定されている

gemini-browser スキル（`SKILL.md:13`）と実行コード（`gemini-browser.mjs:15`）は、Chromeを操作するサブエージェントのモデルを `gpt-6.2-sol`／`medium` に固定しています。

- **問題:** アダプター自身のガイドは、モデルを設定やアカウントに合わせて選ぶ方針。このモデルが使えないアカウントでは経路そのものが動かない。生成時の用語チェック（`TERMS`）は上流のスキルだけを検査するので、アダプター独自のスキルでは見逃される。
- **修正案:** `.codex/pstack.json` にブラウザ中継用の設定（例: `roles` の新しい役割）を置き、今の値は既定値にする。生成時の用語チェックをアダプター独自のスキルにも広げる。
- **追記:** 一般向けのGeminiアプリへソースを送る経路なので、送った内容がGoogle側でどう保存・利用されるかはアカウントの設定と組織の方針で決まる。スキルの承認手順に、その確認を明記するとよい。

### L3. poteto-modeのSKILL.mdが上限まで残り159バイト

生成された `skills/poteto-mode/SKILL.md` は7,841バイトで、上限の8,000バイト（`generate.mjs:18`）に近づいています。上流が少し増えるだけで生成が失敗します。生成が失敗で止まるのは正しい設計ですが、上流を取り込むたびに作業が止まります。

- **修正案:** `skillReferences`（`generate.mjs:19`）に poteto-mode の Principles 節を加え、`references/principles.md` に切り出す。

### L4. Codexの生成がClaude Codeツリーの生成と結合している

`renderCodex` は上流lockのダイジェストが一致しないと例外を投げます（`generate.mjs:176`）。共通の生成スクリプトはその後で書き込むので、pstackを上流から取り込んでCodexのlockを更新するまでは、Claude Codeツリーも再生成できません。

- **関連:** フォークは上流が持つファイル（`scripts/generate-pstack-harness-trees.mjs`、`.github/workflows/validate-plugins.yml`、`harness/pstack/README.md`、`README.md`、`.gitattributes`）を編集している。上流と同期するたびに衝突しやすい。
- **修正案:** Codexの生成を別のエントリーポイント（例: `scripts/generate-pstack-codex.mjs`）に分け、上流のスクリプトへの差分を最小にする。少なくとも、lock不一致のときにClaude Codeツリーの生成と検査は続けられるようにする。

### L5. 再帰的な委任の防止が環境変数だけに頼っている

workerからさらにpstackの実行を始めさせない仕組みは、環境変数 `PSTACK_DELEGATION_DEPTH`（`codex-session.mjs:140`、`agent-config.mjs:124-128`）だけです。利用者がCodexの `shell_environment_policy` で引き継ぐ環境変数を絞っていると、この変数がworkerのシェルに届かず、防止が働きません。プロンプトでも禁止しているので、実害は限られます。

- **修正案:** `prepareCodexSession` で `-c shell_environment_policy.set.PSTACK_DELEGATION_DEPTH="1"` も渡し、利用者の設定に関係なく届くようにする。

### L6. 文書と同梱物の細かい不整合

- `README.md:3` は「59 regular pstack skills」と書いているが、同梱は60個（`check-pstack-docs` も60と報告）。
- `README.md:58,63` のApp Serverの例のパスが `0.15.50` のまま。現在のパッケージは `0.15.51`。
- poteto-help の引用先（`workflow-overrides.mjs:158`）が、フォークの固定されていない `main` を指す。インストールした版と内容がずれ得るので、lockのコミットか版で固定する。
- `skills/poteto-mode/scripts/worktree-audit.sh` が `~/.cursor/projects/…` のパスを持ったまま同梱されている。Codexツリーのどこからも参照されていないので、除外するか置き換える。
- watch-pr のセットアップ（`watch-pr.mjs:290`）は、古い版のキャッシュと `.invalid-*` ディレクトリを削除しない。

## 良い点

上流を無改変のまま取り込み、変化を確実に検出する作りは、今後もそのまま維持すべきです。

- **上流の取り込み方:** `pstack/` と cursor-team-kit の3スキルには一切手を入れず、固定したコミットとダイジェスト（`upstream.lock.json`）から生成している。上流が変わると生成が止まるので、見落としが起きない。
- **置換ルールの厳格さ:** `workflow-overrides.mjs` の置換は、一致がちょうど1件でないと失敗する。上流の文言が変わったときに、古い指示が黙って残ることがない。
- **サイズ制限の検査:** Codexの8,000バイト制限を生成時に検査し、長いスキルは `references/` に切り出している。
- **実CLIでのCI:** 実Codex CLI（0.169.0と0.173.0、UbuntuとWindows）で、インストール・更新・削除、セッション再開、App Serverでのスキル解決を試験している。
- **プロセスと状態の扱い:** プロセスツリーの停止、状態ファイルのアトミック書き込み、実行ロック、PID再利用への配慮が丁寧。
- **レビュー用スナップショットの正確さ:** staged・unstaged・未追跡の変更を再現した後に元と照合し、作成中に元が変わると失敗する。フックとインデックス更新も止めている。
- **外部プロバイダの隔離:** 承認したファイルだけを置いた別ディレクトリ、環境変数の許可リスト、Claude Code の `--restricted --safe-mode --permission-prompts none` で隔離している。送信したかどうかが不明な試行は、自動で再送しない。

## 未検証の範囲と次の手順

このレビューはLinux上でのコード読解・テスト・偽CLIによる追試に基づいています。次の4点は確認できていません。

- Windows専用の経路（スキップした5件。Windows版Claudeの通信確認、ConPTYでの入力、Windowsのプロセスツリー停止など）
- Antigravity CLIの実際の挙動（フラグと初期化イベント）
- 実モデルでのworker・レビュー・継続計画（Codexが未ログインのため、偽CLIで代用した）
- Codex CLI 0.173.0 での統合テスト（CIの行列には含まれている）

推奨する対応順は次のとおりです。

1. M3：READMEの記述を直す。文書だけで済み、利用者の誤解をすぐに防げる。
2. M1：レビュー用worktreeを自動削除し、`cleanup` コマンドを追加する。
3. M2：共有の上限と規則を文書にし、検出パターンを絞り、拒否の理由を詳しく返す。
4. L3：poteto-modeの切り出しを、上流で失敗する前に用意する。
5. 残りの軽微な指摘は、まとめて1本のPRにする。

### 参照

- [htanaka1234/plugins のレビュー対象コミット 4b0a343](https://github.com/htanaka1234/plugins/commit/4b0a343424d564a8cdc946293f179653e74085b8)
- [cursor/plugins の上流固定コミット eae858f](https://github.com/cursor/plugins/commit/eae858f3b0c8f6feb1cc2b37095d13133261fc58)
- [互換性レポートが追跡先として挙げる Issue #1](https://github.com/htanaka1234/plugins/issues/1)
