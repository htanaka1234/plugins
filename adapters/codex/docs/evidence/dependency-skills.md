# 依存 Skill の実機試験

2026-12-04 JST。Windows ネイティブ Desktop 内の独立したサブエージェントが、インストール済み `%CODEX_HOME%\plugins\cache\pstack-codex\pstack\0.15.50` から3件の SKILL.md と同パッケージ内の `docs/harness/codex.md` を読み、指示に沿って実操作した。アダプター基点は `e087b7734db5cfadfee7937396a35834d5bfb7a2`。この試験の被験者は既に起動済みのサブエージェント1名。開発ツリー内のスキルを代読せず、追加のモデル起動も行っていない。スキルピッカーによる自動起動はこの試験の対象外。

| インストールしたファイル | SHA-256 | 結果 |
| --- | --- | --- |
| skills/control-cli/SKILL.md | `145d06d8ed5366ffb1bffad0b7bcdb13f7d3bed40b859e7c7d49fd6f9a9ef4fc` | PASS |
| skills/control-ui/SKILL.md | `a3e4f8476622bc88505d65a0dd1db416d795dfa76b550e72b8585234cd35c500` | PASS |
| skills/deslop/SKILL.md | `4b32984e5a67481e77f4e29851a9f28dde6607946c62e00d21d7a5b51c02bf4c` | PASS |

**control-cli**。専用の Node CLI は tty を要求し、件数を尋ねて2倍した値を返す。Windows の `conhost.exe --headless --width 80 --height 24 node <script>` をドライバーに使用。まず実キャッシュの `runtime/tty-probe.mjs` で `PTY_READY` を観測し、「端末検証」と CR を送信、`PTY_INPUT "端末検証"` と終了0を確認した。新しいセッションで対象 CLI を起動し、`Count:` を確認してから `21` と CR を送り、`Double: 42` と終了0を得た。初回に「コロン直後の空白」まで照合すると、コンソールがその空白をカーソル制御シーケンスで表したため6秒でタイムアウトした。表示される文字だけを待つ再試験で合格。

**control-ui**。専用 Node HTTP サーバーはループバックにバインドし、`GET /inventory` のみを返す。Chrome の専用タブを Desktop のブラウザコントローラーで開いた。アクセシビリティーツリーで見出し `Local inventory test`、ボタン `Add one unit`、出力 `Units: 4` を観測。ツリーに掲載されたボタンを1回クリックし、更新後のツリーで `Units: 5` と同ボタンへのフォーカスを観測した。実測 URL は `http://127.0.0.1:54599/inventory`。専用サーバーは120秒で終了する。インアプリブラウザが提供されなかったため、接続済み Chrome を使った。

**deslop**。簡単な在庫ラベル関数と正値・ゼロ・負値の3ケースを持つ専用リポジトリを作成。fixture の main は `247c94f61cd0e96c42c7f7e1ce6cf3a7862482ba`。別ブランチで意味の重複したコメントと分岐内の中間変数を含む10行の関数を用意し、`git diff main -- stock.mjs` で変更箇所を確認した。`node --test stock.test.mjs` は修正前に3/3合格。分岐を元の単一式へ戻し、同一テストが修正後も3/3合格。`git diff main -- stock.mjs stock.test.mjs` は空で、テストの編集を伴わないことも確認した。

## ketchup-video の条件付き実行

**PASS**。同じ Desktop サブエージェントがインストール済み `skills/ketchup-video/SKILL.md`（SHA-256 `60acb9dcfe4c78152dd32fcb82a9c38e3722353aaa258356c86a4e25aaef9be9`）と、参照先 ketchup、bro、Codex ガイドを使用。上記の実測 diff と3ケースの結果を素材として、分岐ごとの中間変数から単一式への変化を2場面で示した。System.Drawing で専用の字幕帯を含むスライドを作り、既設 Playwright 付属 `ms-playwright/ffmpeg-1011/ffmpeg-win64.exe` で無音 VP8 WebM を生成。追加ダウンロードなし。

出力はこのホストの `dist/p1-dependency-Jpfb9a/video/stock-change.webm`、2,039,322 バイト、SHA-256 `3f0d2b13fb858eb05a480da876483c8bc3f3f472e3a48f5098dcd5b3f36756d2`。映像を全フレーム PNG にデコードし、640×360、毎秒4フレーム、全131フレーム・32.75秒を実測した。1–64枚目と68–131枚目がそれぞれ同じハッシュで各16秒保持され、65–67枚目はすべて異なる遷移フレーム。日本語字幕とコード・ラベルの単語を ICU 単語分割で数えると各31語以内で、各場面の字幕は足りる時間表示された。デコード後の1枚目と131枚目を640×360で目視し、字幕が切れずコードと重ならないことを確認した。動画はローカルの検証成果物とした。
