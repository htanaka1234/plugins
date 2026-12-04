# Windows Desktop 実測記録

2026-12-04 JST。対象は `e087b7734db5cfadfee7937396a35834d5bfb7a2` と、その作業ツリーの修正。以下ではプロファイルパスを Windows の環境変数で表記する。

## 実行ファイルとインストール状態

| 検証項目 | 結果・方法 | コマンドまたは観測値 |
| --- | --- | --- |
| OS | PASS・実機 | Node の `os.release()` は 10.0.26300、`process.arch` は x64、`process.platform` は win32。対象シェルは Windows ネイティブ。 |
| Desktop App | PASS・登録情報と稼働プロセス | `Get-ItemProperty 'HKCU:/Software/Classes/Local Settings/Software/Microsoft/Windows/CurrentVersion/AppModel/Repository/Packages/OpenAI.Codex_*'` と `Get-Process ChatGPT,codex`。起動中のアプリは `C:\Program Files\WindowsApps\OpenAI.Codex_26.1123.13983.0_x64__2p2nqsd0c76g0\app\ChatGPT.exe`。 |
| Desktop 同梱 CLI | PASS・実行 | 上記 `app\resources\codex.exe --version` の標準出力は `codex-cli 0.173.0-alpha.4.1`。同じ実行ファイルで `plugin add --help` が終了 0。 |
| アクティブな CLI | PASS・実行 | シェルの `CODEX_APP_RUNTIME_CLI_PATH` と `CODEX_CLI_PATH` は共に `%APPDATA%\npm\node_modules\@openai\codex\node_modules\@openai\codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe`。稼働中の codex.exe プロセスのパスとも一致し、`--version` は 0.173.0。 |
| PATH の CLI | PASS・実行 | `Get-Command codex -All` は `%APPDATA%\npm\codex.ps1`、`codex.cmd`、拡張子なしのシム、上記ネイティブ EXE を列挙。`codex exec resume --help` に JSON・スキーマ・最終メッセージ出力の3フラグ。 |
| キャッシュされた別の App Server 用 CLI | PASS・ファイルを実行 | `%CODEX_HOME%\plugins\.plugin-appserver\codex.exe --version` は 0.167.0-alpha.4.1。Desktop がこの個体を選択した証拠は今回取得していない。 |
| ホームと Marketplace | PASS・設定の該当キーを確認 | 実際の `CODEX_HOME=%USERPROFILE%\.codex`。`config.toml` の `plugins."pstack@pstack-codex".enabled=true`。`marketplaces.pstack-codex` の `source_type=local`、`source=\\?\C:\src\pstack-codex-adapter`。 |
| インストール済みパス | PASS・読み取り | `%CODEX_HOME%\plugins\cache\pstack-codex\pstack\0.15.50`。この調査セッションの利用可能スキル一覧で確認できたパスは、当該ディレクトリ下の control-cli、control-ui、deslop、setup-pstack。明示呼び出し専用スキルはこの一覧に含まれていない。 |
| 初期キャッシュの再現性 | FAIL・全ファイルの比較 | 生成ツリー715ファイルとインストール済み711ファイルの上流ロックは共に `43fc4fd50d73f4f32cca95cf8563a4c7b24b80c9`。生成物にある `poteto-help/references/{skill-catalog,workflows}.md` と `statechart/references/{lean-workflow,tla-workflow}.md` の4ファイルがインストール先で欠落し、複数のランタイム・SKILL.mdにも相違があった。 |

初期パッケージの SHA-256 は生成ツリーが `f9e6f81af72be77a04d8b52d8949a3c65511db1da9cd0e1606e7c7323774395a`、既存のインストール先が `8ad80db5edba897e3a1f989979509c9050a487595045b68eab1d1343c921f6c1`。各ルートの通常ファイルをスラッシュ区切り相対パスの昇順で列挙し、各パスの UTF-8 バイト、NUL 1バイト、ファイル内容の生 SHA-256 32バイトを順にハッシュした。上流ロックはアダプター生成元コミットを同定しない。

## 依存関係と権限

| 検証項目 | 結果・方法 | 観測 |
| --- | --- | --- |
| 必須コマンド | PASS・各コマンドのバージョンを実行 | Node.js v24.15.0 `%ProgramFiles%\nodejs\node.exe`、Git 2.53.0.windows.1 `%ProgramFiles%\Git\cmd\git.exe`。 |
| 任意コマンド | PASS・各コマンドのバージョンを実行 | GitHub CLI 2.90.0 `%ProgramFiles%\GitHub CLI\gh.exe`、PowerShell 7.6.9 `%ProgramFiles%\WindowsApps\OpenAI.CodexPrimaryRuntime.v26-1130-87-0_26.1130.87.0_x64__3k8sg7r9htsxt\dependencies\native\powershell\pwsh.exe`。 |
| Bun と形式検証 | BLOCKED・起動プローブ | Bun、Java、Lean、Pele は標準 PATH で ENOENT。watch-pr の準備済みキャッシュを doctor が検出できず、GitHub の PR・CI 読み取りと TLA+/Lean 実行はこの診断では検証できない。 |
| 認証とモデルカタログ | PASS・ローカル CLI メタデータ | 0.173.0 で `login status` が成功。`debug models` には gpt-6.2-sol/astra、gpt-6.1-terra/sol、gpt-6-astra/sol/luna、gpt-5.6-sol/terra/luna、gpt-reserve、codex-auto-review の12件。low、medium、high、xhigh、max は全掲載モデル。ultra は gpt-6-luna、gpt-reserve、codex-auto-review を除く9件。各モデルでの推論実行は NOT_TESTED。 |
| シェルと権限 | PASS・セッション設定とコマンド観測 | 管理下の workspace-write、外部ネットワーク制限、`CODEX_SANDBOX_NETWORK_DISABLED=1`。設定・キャッシュへのシェル書き込みは承認対象。Get-AppxPackage、WSL一覧、GitのMSYS名前空間作成はサンドボックスで拒否を観測。権限を伴うホスト試験は別記。 |
| WSL2 | PASS・承認済みホスト読み取り | `wsl --list --verbose` は Ubuntu、docker-desktop、Debian、podman-machine-default の4件すべて WSL2。Ubuntu は `uname -srm` で Linux 6.18.33.2-microsoft-standard-WSL2 x86_64、Git 2.43.0。非対話シェルの PATH に gh は存在、node、codex、bun は存在しなかった。 |
| クラウド | NOT_APPLICABLE | 本試験は同じ Windows PC とその Linux コンテナ上で実施。クラウドランナーは起動していない。 |
| Windows PTY | PASS・インストール済みの tty-probe に入出力 | `conhost.exe --headless --width 80 --height 24 node <installedPath>/runtime/tty-probe.mjs` を起動。準備表示を待って「日本語確認」と CR を送信し、`PTY_INPUT "日本語確認"`、終了 0。パイプ経由の RTK では `PTY_UNAVAILABLE`、終了 1。別途 Git 付属 winpty では日本語の返答後に wrapper 自体が assertion で終了 3 となった。 |

Desktop セッションからはサブエージェント、UI 操作、ブラウザおよび GitHub などのコネクタが提示された。独立した worker/reviewer の CLI セッションは別設定で起動する。doctor の `mcp-isolation` は CLI が MCP 設定を列挙・無効化できることまでを検査する。

## Windows の長い作業ディレクトリ

**FAIL（インストール済み runtime の実行）**。アダプターの基点は上記と同じ。Node.js 24.15.0 と Git for Windows 2.53.0.windows.1 で、日本語と空白を含む 307 文字のディレクトリに対する `fs.existsSync` は true。そこを cwd にした `spawnSync('git', ['--version'])` は子プロセスを起動できず ENOENT を返した。Git と Node の実行ファイルを絶対パスで指定しても同じ結果だった。

Git リポジトリの有無を切り分けるため、短いパスで空コミットを作成し、通常の Git リポジトリ全体を別の長いディレクトリにコピーした。元と複製は同じ HEAD `dabf47b6e92f4baeaf21af531d4e99ab60bd5d34`。以下の文字数はドライブから末尾までの UTF-16 コード単位数。

| 対象とコマンド | 結果 |
| --- | --- |
| `node <installedPath>/runtime/pstack.mjs worktrees --cwd <56文字のコピー元>` | PASS。worktree と上記 HEAD を返し終了 0。 |
| 同コマンド、`--cwd <310文字のコピー先>` | FAIL。終了 1、`git worktree failed: spawnSync git ENOENT`。 |
| 同コマンド、`--cwd <path.toNamespacedPath(コピー先)>` | FAIL。終了 1、`git worktree failed: fatal: Unable to read current working directory: Filename too long`。 |
| `spawnSync(process.execPath, ['--version'], {cwd: namespacedPath})` と Git の `--version` | PASS。どちらも終了 0。Windows の拡張パス表記で子を起動できる。 |
| 同じ拡張パスの cwd で `git -c core.longpaths=true worktree list --porcelain` | FAIL。Git 本体が cwd を取得できず終了 128。短い親から `git -C <長パス>` を試しても `Filename too long`。このボリュームの8.3短縮名を使っても Git が同じエラーを返した。 |

この環境では、子を起動できるように拡張パスを渡す変更だけでは worktree 操作が成立しない。再現には `git init --template=` と `git commit --allow-empty` で短い対照リポジトリを用意し、同じ内容を日本語と空白を含む長さ310文字のディレクトリへコピーして、上記の `worktrees` を順に実行する。受入テストを継続する際は短い実パスに別の checkout と state を作る。`core.longpaths` は調査コマンドのみに指定した。

## doctor の再現と回帰

初期キャッシュで `node <installedPath>/runtime/doctor.mjs --cwd <repo> --state-dir <temp>/pstack-doctor --json` が終了 0。全必須チェックが ready だった。対象外のシェルでの実行や途中のキャッシュ読み込みにはこの結果を適用できない。

| 検証項目 | 修正前 | 修正後 |
| --- | --- | --- |
| Desktop の実行ファイル選択 | FAIL・単体。Desktop が指定したランタイムが存在しても PATH の npm launcher を選んだ。 | PASS・単体と Windows 実測。`PSTACK_CODEX`、`CODEX_APP_RUNTIME_CLI_PATH`、PATH の順で選択。doctor の `codex.detail` にバージョンと実行先を表示。 |
| 不完全なインストールの診断 | FAIL・模擬統合。worker.md と結果スキーマを fixture パッケージから除いても bundle=ready。 | PASS・同一 fixture。bundle=prepare の詳細に欠けた2ファイルを列挙。 |
| Windows プロセスの停止 | FAIL・Desktop シェル実測。初期版 doctor が終了 0 でも taskkill による停止を確認できなかった。 | PASS・診断の判定を検証。同じシェルで `process-tree-stop=prepare`、`Could not confirm that the Windows process tree stopped: taskkill did not finish within 5 seconds.` を出力。承認されたホストシェルの同じ診断は ready。ランナー自身のタイムアウト経路に寿命8秒の Node プロセスを1つだけ渡す。権限を変更せず、子孫を含む停止は別の process.test.mjs で検査する。 |

最初の2件は `node --test --test-name-pattern "Desktop runtime|partial installation" adapters/codex/tests/runtime.test.mjs` で修正前に2件失敗。停止判定も `--test-name-pattern "process-tree stop"` で修正前に必須チェック未定義という失敗を観測した。Windows の Node テストには実モデルやサービス応答を使っていない。

## クロスプラットフォーム実行記録

### 子 Codex が起動できない条件の再検証

通常シェルで失敗した Worker 2件、Reviewer 1件、継続計画1件の保存ログには、状態 DB を開けないという SQLite エラー14の警告があり、その後 `failed to initialize in-process app-server client` と Windows エラー5で終了していた。最後のエラーには拒否されたパスが含まれない。修正後の Worker と継続計画は、開始イベントがなく、この起動エラーが記録されたとき、構造化結果にもアクセス拒否を明記する。

Codex CLI 0.173.0、通常権限、専用の空の `CODEX_HOME` とローカルの模擬プロバイダーで保存先を切り分けた。実モデルの呼び出しは0回。各条件では別のホームを用意した。

| 設定 | 判定と観測 |
| --- | --- |
| ホームと別置きの `CODEX_SQLITE_HOME` がともに書き込み可能 | PASS。指定先に6個の DB ができ、ホームの `sessions` には1件の JSONL ができた。別の App Server プロセスから同じスレッドを再開できた。 |
| 同じ構成で `sessions` の位置に通常ファイルを置く | FAIL。初回は完了イベントが返ったが、再開時はエラー267。 |
| 書き込み可能な DB とログ保存先を指定し、生成したテスト用 `installation_id` だけを読み取り専用にする | FAIL。`codex exec --ephemeral --sandbox read-only --json` は4個の DB とログ DB を作成した後、実機と同じ起動エラー5で終了。イベントとプロバイダー要求はともに0件。 |

SQLite だけを移しても、インストール ID の初期化やセッション履歴の保存に必要なアクセス権は得られない。0.173.0 のソースでは既存の ID も読み書き両用で開く。通常の実ユーザーホームで、ID の内容を読まずに open と close だけを行うと、読み取り専用は成功し、読み書き両用は EPERM だった。実機の終了ログはファイル名を示さないが、このホームは少なくともその起動条件を満たさない。既存の認証・ホーム・保存先の設定は変更していない。[対象版のインストール ID 初期化](https://github.com/openai/codex/blob/rust-v0.173.0/codex-rs/runtime-agent-instance/src/installation_id.rs)

### Windows と Linux の全テスト

停止処理の修正直後は通常シェルの `doctor` が全必須項目を ready として終了0になった。既定ホームを使う Worker は同じシェルで起動を拒否されたため、確認済みバージョンに `codex-installation-id` の診断を追加した。修正した doctor の実行コマンドは `node <installedPath>/runtime/doctor.mjs --json --cwd <fixture> --state-dir <state>`。通常シェルは `codex-installation-id=prepare`、`process-tree-stop=ready`、終了1。標準承認を受けたホストで同じコマンドを実行すると両項目が ready になり、終了0だった。別の read-only Reviewer は同じホストで実際に起動し、専用 README の先頭行と一致する構造化応答を17.653秒で返した。

停止処理の修正後、通常の Desktop シェルで `node --test adapters/codex/tests/process.test.mjs` を実行した。Windows で適用可能な5件はすべて合格した。期限終了時の子・孫の停止、別起動のプロセスの生存、割り込み、同期 PID 通知を観測した。親だけが先に終了して孫が出力を保持するケースでは、期限時にパイプを解放し、停止未確認を報告した。Windows のツリー停止では、アクセスできない子孫が列挙から外れる場合がある。[Microsoft の Process.Kill 仕様](https://learn.microsoft.com/en-us/dotnet/api/system.diagnostics.process.kill)

Linux では、親がコード7で終了して孫がパイプを保持すると、修正前は専用 fixture の孫が自然終了するまで12秒間ランナーが戻らなかった。修正後は親の exit イベントでグループの停止を開始し、同じ試験でコード7を保持したまま孫の停止を確認できた。

| 対象 | 判定 | コマンド・観測 |
| --- | --- | --- |
| Windows 10.0.26300 x64、承認されたホストシェル | PASS | `node --test adapters/codex/tests/runtime.test.mjs adapters/codex/tests/portability.test.mjs`、終了0。24件中23件合格、POSIX の実行ビット保持だけ対象外、58.7秒。Windows サンドボックスで同じ checkout filter を使うと Git 付属 sh が NtCreateDirectoryObject のアクセス拒否で起動できない。 |
| Linux amd64、Docker Desktop 29.8.0 | PASS | `node --test --test-reporter=spec adapters/codex/tests/*.test.mjs`、終了0。Node 22.23.5、Git 2.39.5。61件中59件合格、Windows の conhost と taskkill の2件は対象外、12.27秒。 |

Linux は Docker context `desktop-linux` の公式イメージ `docker.io/library/node@sha256:7c400d78797d8cbe3f6bb21d2227b86af4cd24b0014cc9f62ff989cc16de988e` を使った。ローカルの image ID も同値。宣言済み CDI タスクや環境 fingerprint は存在しない。次の PowerShell をリポジトリのルートで実行すれば、同じ読み取り専用マウントから tmpfs にコピーし、ネットワーク・管理権限なしで再試験できる。

```powershell
$inputs = foreach ($path in 'adapters/codex','harness/pstack/codex','pstack','cursor-team-kit','scripts') {
    '--mount'
    "type=bind,src=$((Resolve-Path $path).Path),dst=/inputs/$path,readonly"
}
$image = 'docker.io/library/node@sha256:7c400d78797d8cbe3f6bb21d2227b86af4cd24b0014cc9f62ff989cc16de988e'
rtk proxy docker --context desktop-linux run --rm --network none --pull=never --cap-drop ALL `
    --security-opt no-new-privileges --user node --read-only --tmpfs /tmp:rw,exec,size=1g,mode=1777 `
    @inputs --entrypoint sh $image -ec 'cd /tmp && cp -r /inputs project && cd project && node --version && git --version && node --test --test-reporter=spec adapters/codex/tests/*.test.mjs'
```
