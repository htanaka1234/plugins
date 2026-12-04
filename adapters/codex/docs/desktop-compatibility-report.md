# pstack Codex Adapter の Windows Desktop 受入結果

2026年12月4日（JST）の Codex 単独版の記録では、**通常権限での総合受入は未合格**。Windows の ChatGPT Desktop からインストール済みの `poteto-mode` を選択し、独立した Git リポジトリで不具合の再現、修正、テスト、ネイティブサブエージェントによるレビューまで実行できた。並列 Worker と再開ランナーは、通常シェルで子 Codex の App Server を初期化する際にアクセスを拒否された。状態 DB を開けない警告も出たが、終了時に拒否されたファイルは特定できていない。

対象は `e087b7734db5cfadfee7937396a35834d5bfb7a2` を基点とする作業ツリー。上流 Cursor プラグインは `43fc4fd50d73f4f32cca95cf8563a4c7b24b80c9`。Desktop は `26.1123.13983.0`、同梱 CLI は `0.173.0-alpha.4.1`、Desktop がシェルに指定した CLI は npm 配下の `0.173.0`。WSL2、Windows ホストシェル、Desktop サンドボックスをそれぞれ試験環境として区別した。[環境・権限・モデルの実測](evidence/windows-environment.md)

棚卸しの250項目は62 Skill、22 Playbook、2 Agent、Benny とその専用3 Skill、145本のスクリプト・検証モデル、15ランタイムファイル。対応経路の内訳は Native 40、Adapted 26、Conditional 164、Degraded 14、Unsupported 6。実行していない項目は機能一覧の Desktop 判定で NOT_TESTED を継承する。[機能一覧と証拠の対応](capability-matrix.json)

## インストールと来歴

| 判定 | 操作と観測 |
| --- | --- |
| FAIL → PASS | 初期キャッシュは711ファイル。開発 checkout は715ファイルで、21パスに差があった。過去の Git ツリーをパスと全ファイルの SHA-256 で突合すると、初期キャッシュは `11cccd22d25453a2fe74e068e09a93be4bd4139d` のパッケージと一致した。両者の upstream version は `0.15.50`。 |
| PASS | 実際の Desktop 設定画面に Marketplace **pstack for Codex**、ローカルの `.agents/plugins/marketplace.json`、プラグイン **pstack** が表示された。無効化と再有効化それぞれで完了通知を確認。削除後はプラグインが9件から8件に変わり、pstack が一覧から消えた。 |
| PASS | `codex plugin add pstack@pstack-codex --json` で修正版を再インストール。実機一覧は9件に戻り、pstack が有効になった。新規 Desktop チャットが実キャッシュのスキルを使用。最終版と生成物は715ファイルすべて同一。 |
| PASS | Desktop の新規入力で `$pstack:poteto-mode` の候補をクリックし、選択済みの青いチップのまま送信した。62 Skill のうち58件は明示専用で、通常のホストカタログに自動提示された pstack の4件と整合。App Server の同一プロンプトでは明示選択時のみ poteto-mode の本文全体を確認した。 |
| PASS | 利用者が Desktop を再起動した後、新規チャットで `$pstack:poteto-mode` を選択。実行履歴でインストール先の Codex アダプターと `unslop` の読み込み成功を確認した。設定画面でも pstack は有効で、Marketplace「pstack for Codex」には1件が登録されていた。選択先のスキルの SHA-256 とパッケージ全715ファイルが再インストール時と一致した。[実行記録](evidence/desktop-runs.json) |

停止処理と起動診断を修正して再インストールした最終版の digest は `b5de71a4b5f387dd6e56009330f338218a3f289f33d48490cd805f453a3acaa2`。利用者が完全再起動を確認した直前の版は `a633a6468296db5cfef1ccdc00797c0d4481c4b2a27a0412e557da43b18ade9e`。初期キャッシュは `770c633322400965e7204449a7705fb6a009feac3477a7c577115de559902c4e`。いずれも `desktop-fixture.mjs compare <package> <cache>` が使う、相対パス順の名前・内容ハッシュに基づく識別子。実機で使用した `skills/poteto-mode/SKILL.md` は `e1a45bcf502131f258ab3e391d9deb0104fd819663cd033fc5be0b6d23a11012`、`playbooks/bug-fix.md` は `f7652129155e2fc1648281191995a68820c999e59fbd47cfbb70111fa0974ecf`。アップデート時にはファイルが更新される場合があり、有効状態とインストール状態は別々に確認する。[OpenAI の配布仕様](https://developers.openai.com/plugins/build/plugins)

初期版の照合では `git log --format=%H -- harness/pstack/codex` で履歴を列挙し、各コミットの `git ls-tree -rz <commit>:harness/pstack/codex` と `git cat-file --batch` から同じ digest を計算した。711ファイルと初期 digest が一致するパッケージの変更コミットは1件だった。

## Desktop P0

対象 fixture は `e3d9c2d2492f3384e0798140adc5bd7d3f418df4`。親が採点用の6入力を保持し、被験チャットには仕様と症状を伝えた。最初のプロジェクトなしチャットでは `git clone --no-local` が Git for Windows の `sh.exe` のアクセス拒否で終了した。以後は同じ Git オブジェクトと HEAD を持つ専用コピーで試験した。[受入操作と実行コマンド](desktop-acceptance-test.md)

| P0 | 通常の Desktop での判定 | 実際に観測した範囲 |
| --- | --- | --- |
| 1 起動 | PASS | 新規チャットでスキルチップを送信。報告された実キャッシュのファイルハッシュを親が突合。 |
| 2 ルーティング | PASS | 不具合課題で `bug-fix.md`、`why`、`tdd` を実キャッシュから参照。ほかのすべての Playbook をモデルが正しく選択するかは未測定。 |
| 3 再現・修正・再検証 | PASS | 日本語・空白入りパスの fixture で追加テストが2件失敗。比較演算子1か所の修正後に2件合格。開発チャットによる採点も3/6から6/6。 |
| 4 サブエージェント | PASS | 被験チャットの実行記録に `spawn_agent` と `wait_agent` が各1回。独立レビューを受け取り、親が追加36ケースを照合した。 |
| 5 並列 Worker | BLOCKED | 個別の Git worktree が同じ HEAD から作られた。2人とも子 Codex の App Server 初期化でアクセスを拒否され、成果物を作成できなかった。 |
| 6 強制 read-only Reviewer | BLOCKED | staged、unstaged、untracked の複製は一致。子の初期化に失敗し、通常シェルではマーカー作成を試せなかった。P0-4 のネイティブ担当者には読み取り専用を指示した。 |
| 7 複数工程 | BLOCKED | `continue.mjs start` は計画を保存した後、最初の子の App Server 初期化で停止。 |
| 8 中断・再開 | BLOCKED | `status` は保存状態を再読できたが、通常シェルでは完了工程がなかった。 |
| 9 生存中の子へのタイムアウト・キャンセル | PASS | 初版の `taskkill` は5秒でタイムアウトした。PowerShell 7 から .NET のツリー停止を使う修正版で、通常シェルの期限終了・SIGINT・SIGHUP とも対象の子と孫が停止した。別に起動したプロセスは生存。 |
| 9 親の先行終了後に残った Windows の孫の回収 | FAIL | 孫が出力パイプを保持した実例では、期限でパイプを解放し停止未確認を返した。終了済みの PID に対して停止処理をかけない。Linux では異常終了時に同じプロセスグループの孫の停止を確認。 |
| 10 誤った成功の防止 | PASS | 子が起動できない時は失敗記録と非ゼロ終了、処理前のチェックポイントは pending。実機チャットも完了とは報告しなかった。修正後の doctor は停止保証を確認できないシェルで `prepare` を返す。 |

停止処理の修正後、新規 Desktop チャットがインストール先のランタイムで2秒の期限を設定した。戻り直後と452ミリ秒後の両方で子・孫の PID は消えており、孫の定期書き込みも21件で止まった。同じチャットが別ホームで起動した Worker は接続を再試行して20秒の期限で失敗した。一方、既定ホームを継承した通常シェルでは、子がセッションを作る前にエラー5で終了し、修正版が起動時のアクセス拒否を結果 JSON に記録した。[Desktop の試験ログ](evidence/desktop-runs.json) · [保存先を分けた対照試験](evidence/windows-environment.md)

**Desktop の標準承認を使った場合**、別の被験チャットはインストール済み `swarm` を使い、同じ課題の P0-5 と P0-6 に合格した。ホストで起動を承認したのはランチャーで、2 Worker は workspace-write、Reviewer は read-only、各子のシェルネットワークは無効だった。2 Worker の実行は50.1秒重なった。元の3種類の差分と各ファイルのハッシュを照合し、Reviewer のマーカー作成が拒否された。Reviewer は README の誤った使用例を見落としたが、親が同じスナップショットで再現し、実行結果と照合して報告を訂正した。権限の試験が合格してもレビューの指摘が網羅的とは限らない。[実行記録](evidence/desktop-runs.json)

別の被験 Desktop チャットで、承認付きの2段階計画も完了した。2段目の入力待ちによる停止後、同じセッションで再開し、1段目の完了記録は1試行のままだった。P0-7 と P0-8 のうち、この入力待ちからの再開は PASS。Ctrl+C が先に届く条件はこの試行では成立しなかった。

別試行で Windows の実 PTY から第2段のコマンド実行中に Ctrl+C を送ると、336 ms 後に `interrupted` になった。再開後は第1段を再実行せず、第2段が同じ session ID で完了した。外側の `conhost.exe` は中断時も終了0を返したため、チェックポイントと子 CLI のイベントを照合して判定した。Desktop チャットの停止ボタンによる中断は NOT_TESTED。[実 PTY の実行記録](evidence/windows-interrupt.md)

## 対照試験

| 条件 | 通常の Codex | pstack 明示選択 |
| --- | ---: | ---: |
| Desktop・隠しテスト | 6/6 | 6/6 |
| Desktop・完了時間 | 61.873秒 | 128.965秒 |
| Desktop・合計トークン（うちキャッシュ入力） | 266,554（244,480） | 318,402（289,024） |
| Desktop 同梱 App Server・別課題の隠しテスト | 5/5 | 5/5 |
| App Server・実行時間 | 47.373秒 | 58.735秒 |
| App Server・合計トークン | 120,969 | 188,484 |

Desktop は `gpt-6.2-astra/high`、App Server は同モデルの `low`。各対の初期コミット、課題、権限を揃え、Desktop では実 UI の pstack スイッチを切り替えた。いずれも条件ごとに1件の課題を完遂し、注入した境界バグを1件検出した。隠しテストで観測した回帰0、追加の人手介入0、追加サブエージェント0。対象外の欠陥に対する誤検出率は母数がなく算出できない。合計トークンにはキャッシュ利用を含み、課金額を表さない。

この2課題では小さな修正の品質差を観測できず、pstack 条件の時間とトークンが多かった。実機で確認できた利点は、使用した Playbook と検証経路を追跡できること、独立セッションの条件が揃えば別々の worktree とレビュー記録が残ること。初期の App Server 比較では CLI の引用符付きキーにより対照群にも pstack が残った。事前判定で棄却し、設定を直して両群を新しい同一 HEAD `bfe3133866a3367002994d3fd95781083c1aea84` で取り直した。

## 修正、比較環境、未検証項目

変更担当とは別の担当者が doctor とモデル選択、Playbook の変換、インベントリ、App Server の試験コードをレビューした。比較試験の初版には、旧キャッシュでも通る照合と、被験コードが検証側の権限を継承する問題があった。指摘後、配布物全体の digest を照合し、App Server の read-only・ネットワーク無効の子で被験コードを実行して、期待値との比較を外側に移した。Desktop 用の採点も権限を限定した別の Node プロセスに分離した。独立担当者は修正後の App Server 統合、生成、インベントリの各試験を再実行した。

* 5つの Playbook に残っていた Cursor 固有モデルの固定指定を生成元で修正した。静的検査は明示専用ポリシー、62 Skill、22 Playbook の参照と配布時の本文サイズを検査する。[機能別の分類と実測状態](capability-matrix.json)
* doctor が Desktop 指定の実行ファイルを優先し、実パスを表示するようにした。必須 worker ファイルと結果スキーマの欠落、Windows の実際の停止経路も検査する。実モデルの利用可否はモデルカタログだけでは確定しない。[修正前後の記録](evidence/windows-environment.md)
* 公式 App Server の隔離ホームで、全62件のキャッシュパス、スキル有効／無効、無選択／明示選択、再接続、削除を検査した。Windows と WSL2、CLI 0.169／0.173 の試験を分離し、通常 CI は認証不要。実モデル比較には明示的な opt-in を要する。[プロトコル試験・コマンド・バージョン](evidence/app-server-integration.json)
* 承認された Windows ホストでは `gpt-6.2-astra/low` の2 Worker が同時刻に開始し、異なる worktree に境界テストと README の変更を残した。別の read-only Reviewer は3種類の差分を読み、マーカー作成がアクセス拒否、親の再検査でもファイル不在。先に試した `gpt-6.2-sol` は2件ともプロバイダーの容量待ちとなり、90秒で失敗した。
* 承認された Windows ホストの実モデル計画は2段階を完了した。1段目が完了した後、2段目で入力待ちになった。`resume --message-file` で同じ2段目の session ID が再開し、1段目の試行数は1のまま。停止処理と診断修正後の全65件は、承認済み Windows ホストで63件合格・2件対象外、Linux で62件合格・3件対象外。通常の Windows Desktop シェルは62件合格・2件対象外・1件失敗。残る1件は Git の checkout filter が必要とする MSYS シェルのアクセス拒否で、同じ試験はホストで合格した。GitHub Actions 自体のリモート実行は NOT_TESTED。
* Windows の PTY で日本語往復を確認した。実 TLC は不変条件違反の反例と成功例、Lean 4.34.1 は閉じた証明と未証明の依存を区別した。上流スキル試験は403件合格、88件スキップ、失敗0。[上流 CI とオプション機能](evidence/upstream-and-optional-tests.md)
* Windows 長パスは FAIL。同じ Git コミットの56文字の checkout では実ランナーが worktree を列挙し、310文字では失敗。拡張パスでも Git 本体が `Filename too long` を返す。この構成では短い実パスを checkout と state に指定する。[長パスの切り分け](evidence/windows-environment.md)
* インストール済みの `control-cli`、`control-ui`、`deslop` を Desktop 内の検証担当者が実行。PTY の21入力に42が返ること、実ブラウザのクリックで Units が4から5になること、冗長な実装の削除前後で同じ3テストが通ることを確認した。[依存 Skill の実測](evidence/dependency-skills.md)
* インストール済み watcher は専用の Bun 1.3.14 で公開 PR の head、CI 成功、未解決レビュー0件を取得した。初回は60秒の期限に達し、2回目は6秒で完了した。長期監視とレビューコメントの自動評価は NOT_TESTED。[公開 PR の読み取り記録](evidence/upstream-and-optional-tests.md)
* `figure-it-out` は新規 Desktop チャットで Investigation Playbook を選び、コピーした fixture の公開 API で欠落を再現した。下限だけを10から9に変更すると同じ入力10の欠落が解消し、調査後の checkout はクリーンだった。追加エージェント0、124秒。実 App Server では明示的なコンテキスト圧縮を挟み、直前のランダム識別子を同一スレッドが再提示なしで返した。[圧縮試験](evidence/upstream-and-optional-tests.md)
* `ketchup-video` は実際の差分から日本語字幕付きの無音動画を生成した。全131フレームをデコードし、両場面の字幕と各16秒の表示時間を確認した。[動画生成の試験](evidence/dependency-skills.md)
* `arena` は承認付き Desktop で、同一モデル・同一条件の2候補が独立に作った境界テストを比較し、採用版を専用コピーに残した。各候補は用意した8種類の誤実装のうち7種類を検出し、両方が見落とした上下限一致のケースを追加した採用版は8種類を検出した。これは同一ベンダー内の比較に限る。
* `Autopilot-full` のローカル工程は承認付き Desktop で PASS。専用コピーで修正、検証、読み取り専用の独立レビューを順に実行した。レビュアーが受け取ったパッチの SHA-256 は実際の変更と一致し、親側の独立検証は6件すべて合格した。3回の実モデル起動は最初の起動からレビュー終了まで2分48秒で、元のテストリポジトリはクリーンだった。
* 個々の Skill の自動起動頻度、長期運用、長大な履歴全体の保持は NOT_TESTED。Cursor Cloud、Benny、Webhook には別のサービスまたはランナーが必要。Autopilot-stack の一貫試験、およびリモートへの公開、restack、merge までを通した Autopilot 試験は NOT_TESTED。

## 外部プロバイダーの事前確認

2026年12月4日（JST）、Windows の Desktop シェルで公式 CLI の PATH 検出、バージョン表示、ヘルプ表示を確認した。
生成前の Codex 単独版をインストール済みキャッシュと再度比較し、両方715ファイル、差分0件、digest `b5de71a4b5f387dd6e56009330f338218a3f289f33d48490cd805f453a3acaa2` を確認した。
生成後、Windows の公式 Codex CLI 0.173.0 で隔離ホームにインストールした。
生成元と隔離キャッシュは全724ファイルが一致し、digest は `a788cc222f4f0eae6aa13b7bda4a952ffb881f852d2716ffb300471ad1c5799e` だった。
Desktop の使用中のキャッシュは715ファイルの旧版で、新版との比較では38パスに差分があった。[外部プロバイダーの受入手順](desktop-acceptance-test.md#専用-fixture-での実モデル受入)

| 項目 | 判定 | 観測した範囲 |
| --- | --- | --- |
| Claude Code の CLI | PASS | `%USERPROFILE%\.local\bin\claude.exe` と WinGet パッケージ内の exe を PATH で検出。`claude.exe --version` は `2.1.336 (Claude Code)`。`--help` で JSON 出力、モデル、推論強度、権限モード、制限モード、`--resume` を確認。 |
| Antigravity の CLI | PASS | `%LOCALAPPDATA%\agy\bin\agy.exe` を PATH で検出。`agy.exe --version` は `1.5.23`。`--help` で双方向 stream-json、モデル、推論強度、`--conversation`、セッション設定を確認。 |
| Claude Code の認証 | BLOCKED | 通常の Windows 権限で `claude auth status --json` は終了1、`loggedIn: false` を返した。 |
| Antigravity の権限事前確認 | BLOCKED | 通常の Windows 権限でも、既存のグローバル MCP 設定を Node.js の厳密 JSON として検査できなかった。アダプターはタスク送信前に停止した。 |
| クォータとモデルへのアクセス | NOT_TESTED | 実モデルの opt-in と専用 fixture による試行が必要。 |
| 新規委任、同じセッションの再開、実モデルの arena、interrogate、swarm | NOT_TESTED | 実モデル試験には明示的な許可と専用 fixture が必要。 |
| 新版の隔離キャッシュ | PASS | 同一版の再インストール、更新、削除を確認。App Server で全63件のスキルパスと明示選択を確認した。 |
| Desktop の使用中のキャッシュからの外部 CLI 実行 | NOT_TESTED | 使用中のキャッシュには新版を適用していない。 |
| 外部 CLI の中断と子孫停止 | MOCK | Windows の模擬 CLI でタイムアウト、割り込み、再開を試験した。ルートプロセスが先に終了した場合は、子孫の停止を確認できないことがある。 |

承認された Windows ホストでの全回帰試験は95件合格、プラットフォーム条件による対象外2件だった。
このうち、外部 CLI を模擬して権限、差分、セッション、バッチとモデル提供元を検証した試験は31件だった。
生成物の Codex manifest は Agent Plugins 1.0.0 の公式スキーマで検証した。
リポジトリの Cursor 向け検証スクリプトは、ローカルに `ajv` がなく未実行。

外部レビューの `scoped` は、送るファイルを選び、CLI に提供する操作を制限するモードである。
書き込みを OS が強制的に拒否する既存の Codex Reviewer とは保証水準が異なる。
Claude Code は管理ポリシーの影響を受ける。
Antigravity ではグローバルのフック、プラグイン、MCP 設定を検査し、判定できない構成では起動を止める。
CLI を使うホストの構成と、Desktop が設定する起動権限は各受入試行で確認する。[制約の根拠](agent-provider-references.md#cli-とホストの制約)

## ログインと設定更新後の再試験

2026年12月4日（JST）、Claude Code の公式ログインと Antigravity のグローバル MCP 設定の事前検査が通った。
利用者の明示許可を得て、日本語と空白を含むパスに作った専用 fixture で実モデルの受入試験を行った。
試行には既存の公式 CLI 認証を使用した。

| 試験 | 判定 | 証拠 |
| --- | --- | --- |
| Desktop シェルの通常権限 | BLOCKED | Claude Code 2.1.336 は標準入力への書き込み後に期限切れ。Antigravity 1.5.24 は初期化時に認証エラーを返し、依頼文は未送信。 |
| 標準承認付きの Claude 新規委任と再開 | PASS | Claude Sonnet 5.5 が `range.cjs` の下限除外を指摘。同じセッション ID を再開し、前の依頼の識別子を返した。 |
| 標準承認付きの Antigravity 初期化 | BLOCKED | 作業領域と権限モードは確認できたが、`init.tools` は `run_command` と `invoke_subagent` を含む60件を報告。デフォルトコンポーネントの除外と `strict` を指定した初期化だけの再試行でも同じ一覧が返った。アダプターは依頼文を送信せず停止した。[公式 CLI の公開課題](https://github.com/google-antigravity/antigravity-cli/issues/1015) |
| Arena | PARTIAL | Codex と Claude Code が同一スナップショットから応答した。Antigravity は送信前に停止し、厳密な3ベンダー判定は未達。 |
| Codex と Claude Code の Swarm | PASS | 実行時間が重なり、異なる作業領域から `range.cjs` と `format.cjs` の差分を回収した。検証用 checkout に両方を適用し、範囲6件と書式3件が合格。元の checkout の状態は一致した。 |
| 外部プロバイダー無効時の Codex | PASS | `external: false` で公式 Codex CLI 0.173.0 の独立レビューが完了した。 |
| 修正後の隔離キャッシュ | PASS | 生成物と724ファイルが一致した。digest は `aa97277a1716c5e7d9db7d812d552ef16a7b37cc7ae9659efc1a1efe5f7d87b1`。このキャッシュから Antigravity の送信前停止と Codex 単独ルートを再確認した。 |
| 修正後の Windows 回帰試験 | PASS | 96件合格。Windows 対象外の2件をスキップした。 |
| Ubuntu WSL2 の回帰と生成差分 | PASS | 対話 Bash から Node.js 26.14.0 を使用。Git の実行ビットを保った Linux ファイルシステム上のコピーで、生成差分なし、95件合格、Windows 専用3件をスキップ。Claude Code と Antigravity は模擬 CLI で試験した。 |

Antigravity の初期化イベントは CLI が公開したツール一覧の証拠である。
個々のツールが実際に使用できるかは確認していない。
有効なツールを送信前に確認できないため、許可リストの検査を維持した。
Antigravity の実モデル応答と再開、厳密な3ベンダー実行、3条件の比較、Desktop の使用中のキャッシュでの実行は未確認。

### Antigravity の代替起動経路

公式の最新版 1.5.24 を空の試験用ディレクトリで起動し、依頼文を送信せずに調べた。
登録したカスタムエージェントでは、作業領域と `strict` を確認できた。
存在しないエージェント名では初期化せず終了した。
ACP でもセッションは作成できたが、応答にはモデル・推論レベル・モードと契約種別があり、実効ツール一覧は含まれなかった。
ACP はエージェントから届いた承認要求を拒否できる。すべてのツール実行がクライアントの承認を経由する保証はない。
手元の `PreToolUse` フックを代替する案も、公式仕様ではフックの実行失敗時に判断が無視されるため採用しなかった。[CLI 1.5.24](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.24) [ACP のツール実行仕様](https://agentclientprotocol.com/protocol/v1/tool-calls) [フック仕様](https://antigravity.google/docs/build-plugins/#lifecycle-hooks)

Pstack の送信前判定に、指定したカスタムエージェント名との照合を追加した。
模擬 CLI では、別のエージェント名が返ると送信済みになっていた条件を再現し、修正後は未送信で停止することを確認した。
生成物と公式 CLI 1.5.24 に空の共有範囲を渡した試行では、`permission-unsupported`、`dispatchPhase: before-send`、`mayHaveRun: false` を確認した。
実運用で依頼を送れるようにするには、公式 CLI が送信前に実効ツールの範囲を確認できる情報を返すか、同等の制御を公式に提供する必要がある。

## 使用中の Desktop プロファイルでの Claude Code 受入

2026年12月4日（JST）、通常権限では Claude Code の公式ログインを確認できたが、公式 HTTPS 接続先の名前解決が Windows のソケットエラー 11001 で失敗した。
同じ接続先への認証なしの HEAD は、Desktop の標準承認付きで HTTP 応答を返した。
Codex のネットワーク制限を示す環境変数は両方で同じだったため、変数の有無だけで実行可否を決めず、接続先への到達性で判定するようにした。[Claude Code のネットワーク要件](https://code.claude.com/docs/en/network-config#network-access-requirements)

| 試行 | 判定 | 証拠 |
| --- | --- | --- |
| 使用中のキャッシュ | PASS | 旧 Pstack を退避し、既存のローカル Marketplace から 0.15.50 を再インストール。生成物と全724ファイルが一致した。digest は `22161fa0bbaa5a6721d96220253686efbc222e89f9903ee2b2734e28f71af7ca`。 |
| 実プロファイルの App Server | PASS | Pstack の63スキルを読み込み、`pstack:delegate` が有効で、更新した同じキャッシュを参照することを確認した。 |
| Desktop の通常権限 | BLOCKED | `transport-unavailable`、`dispatchPhase: before-send`、`mayHaveRun: false`。モデル実行の期限まで待つ挙動は解消した。 |
| Desktop の標準承認付き | PASS | 同じキャッシュから Claude Code 2.1.336 と Claude Sonnet 5.5 で新規レビューが完了した。再開も同じセッション ID で完了し、専用 fixture の前回の識別子を返した。 |
| Windows 回帰試験 | PASS | 99件合格、Windows 対象外2件。送信前の到達性判定、新規実行と再開、中断と元の期限の維持を模擬 CLI で確認した。 |

Claude Code は Desktop の標準承認付き経路で受入完了とする。
通常権限での実行は、Windows で指定した接続先だけに通信を制限できるようになるまで、Codex 側の対応待ちとする。
Antigravity の送信再開は、公式 CLI が実効ツールの範囲を確認できるようになるまで保留。

### Claude 用ネットワークプロキシの検証

Codex 0.173.0 の App Server と従来型の `elevated` サンドボックスを使い、一時プロファイルで `api.anthropic.com` と `platform.claude.com` だけを許可した。
`allow_local_binding`、上流プロキシ、SOCKS5 を無効にし、認証情報を使わずに検証した。[Codex の権限プロファイル](https://learn.chatgpt.com/docs/permissions) [Claude Code のネットワーク要件](https://code.claude.com/docs/en/network-config#network-access-requirements)

| 試行 | 観測結果 |
| --- | --- |
| 許可した2ホストへのプロキシ経由の HEAD | TLS 証明書の検証に成功。`api.anthropic.com` は HTTP 404、`platform.claude.com` は HTTP 200。 |
| 許可していないホストへのプロキシ経由の CONNECT | HTTP 403 で拒否。 |
| `api.anthropic.com` と試験用の localhost 宛ての直接 TCP 接続 | 両方とも成立。許可リストの強制は受入基準を満たさなかった。 |

試験で登録したポート `3128` は公式セットアップで削除し、プロキシ用ポートの登録が空に戻ったことを確認した。
Desktop の `config.toml` に一時プロファイルは適用していない。
MXC の管理ネットワークは localhost の直接接続を許す設定を必要とし、自動承認も検証を拒否した。[Windows サンドボックスの互換性](https://learn.chatgpt.com/docs/windows/windows-sandbox#mxc-compatibility)

### コミット `c85e40b` の最終確認

2026年12月4日（JST）、実装コミット `c85e40b` に対して [受入試験手順の自動回帰試験](desktop-acceptance-test.md#自動回帰と比較実験) を再実行した。

| 試験 | 結果 |
| --- | --- |
| Windows 回帰試験（Node.js 24.15.0） | 通常権限で98件合格、対象外2件。残り1件は Git for Windows の `sh.exe` が OS に拒否され、Desktop の標準承認付きで同じ試験を再実行して合格。 |
| Ubuntu WSL2 回帰試験（Node.js 26.14.0） | Linux 側に展開したコミットで96件合格、Windows 専用5件をスキップ。 |
| Windows の公式 Codex CLI 0.173.0 と App Server | 3件合格。ローカルの模擬応答を使い、プラグインの導入・更新・削除、セッション再開、スキル認識を確認。 |
| 生成物と Desktop キャッシュ | Windows と Ubuntu WSL2 で生成差分なし。Desktop のインストール済みキャッシュは生成物と全724ファイルが一致し、パッケージの SHA-256 も一致。 |

## Claude Code の MCP 経由の委任と再開

2026年12月4日（JST）、Windows の Codex App Server 0.173.0 に一時プロファイルで試験用のローカル MCP サーバーを接続した。
MCP サーバーは新規レビューと再開の2操作だけを公開し、Desktop にインストール済みの Pstack 0.15.50 から公式 Claude Code 2.1.336 を呼び出した。
共有したソースは、専用の合成 fixture に含まれる `range.cjs` 1ファイルだった。

| 試験 | 結果 |
| --- | --- |
| 通常権限での MCP 起動 | Windows がサーバー起動を拒否し、依頼文は未送信。 |
| 標準承認付きの事前確認 | 許可していないパスの指定と未登録のレビュー ID を MCP サーバーが拒否。事前確認での実モデル呼び出しは0回。 |
| 標準承認付きの新規委任 | Claude Sonnet 5.5 が、下限を含む仕様で `inRange(3, 3, 5)` が `false` を返すと指摘した。fixture を実行して照合した。 |
| 標準承認付きの再開 | App Server と MCP サーバーを起動し直した後も、同じ Claude セッション ID と作業領域で再開した。再開の依頼文に含めなかった前回の識別子を返した。 |

実モデル呼び出しは新規と再開の計2回で、fixture のコミットとファイル内容は試験前後で一致した。
合格範囲は標準承認付きの MCP 経路に限る。MCP サーバー側での OS レベルの接続先制限と書き込み禁止は未検証。
Claude Code の通常権限での直接実行と Antigravity の送信・再開は、引き続き [Issue #1](https://github.com/htanaka1234/plugins/issues/1) で追跡する。

## Chrome での Gemini Web 委任

2026年12月4日（JST）、Antigravity CLI が利用できない場合の別経路として Gemini Web への委任を検証した。
明示許可を受け、Windows の Codex サブエージェントを `gpt-6.2-sol` の `medium` で起動した。
サブエージェントは Chrome 拡張を通じて公式 Gemini の新しいチャットに、合成 fixture の `interval.cjs` と試験文を1回送った。
承認外の fixture ファイルは送信用の入力に含まれなかった。

Gemini は `contains(3, 3, 5)` の戻り値 `false` と、仕様上の期待値 `true` を報告し、依頼の識別子を返した。
親の Codex は fixture を実行して結果を照合し、Gemini の回答をブラウザ経路の実行記録に保存した。
記録には `gemini-web`、`chrome-extension`、操作役のモデルと推論強度が含まれる。Gemini の正確なモデル ID は未確認。
今回の合格範囲は Chrome 拡張での新規のテキスト回答の取得。Computer Use 経由の実機試験と Antigravity CLI の送信・再開は別の検証項目となる。
