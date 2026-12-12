# Claude Code 向け指示書（HomeDrill — おうちドリル）

本リポジトリは `spec/`（仕様＝SSOT）と `impl/`（実装）を統合した mono-repo。**最初にこのファイルを読むこと。**
**プランモードは使わない。** 計画・仕様・作業台帳は本リポのドキュメントで管理する（→ 末尾「運用ループ」）。
**Claude Code と Antigravity（Gemini）が交代で作業する**（2026-12〜）。Antigravity 向けの要点は `GEMINI.md`。ルールを足したり変えたらそちらも直す。同時には作業しない。Personal 共通のルールは `../CLAUDE.md`。

## プロジェクトの前提

- ドメイン: 小学生（まずは小1・小3の漢字書き取り）向けの、反復学習プリント作成・A4 印刷・写真＆赤丸花丸スタンプ採点・復習スケジュール管理 Web アプリ。
- 対象: 親（プリント印刷・カメラ撮影・採点・進捗確認）と子ども（A4 紙プリントで学習、がんばりアルバムとグラフを一緒に閲覧）。端末は PC（印刷・管理）、iPad Safari、Pixel 10 Chrome。
- スコープ: ブラウザで動く静的 Web アプリ（ビルドなし）。GitHub Pages から配信する。
- データ: アプリ本体は公開リポジトリ、記録・進捗・採点済み画像は**別の非公開データリポジトリ**（`Routine-data`、`Routine`・`piano-log` と共有、ADR-0002）。

## ハードルール（不変条件・必ず守る）

1. **仕様（`spec/`）の値はハードコードしない。** 既定値（復習間隔・画像圧縮サイズ・既定問題数・スタンプサイズなど）は `impl/src/config.js`、子どもごとの設定（名前・学年・色・`routineId`）は保存先の設定（`drill/settings.json`）から読む。
2. **子ども・学年・教科の違いはデータ／設定で吸収する（ソフト一本化）。** 特定の子どもの名前でコードを分岐させない。将来的に算数など他教科・他学年を問題データ追加だけで広げられる形を保つ。
3. **実名・記録・写真・トークン・接続コードをこのリポジトリに入れない。** このリポジトリは公開。テストや既定値は作りもの（例: `長男`, `次男`, `p2`, `p3`）だけを使う。
4. **`Routine`・`piano-log` を壊さない。** `ghstore.js` は 3 アプリ共通で、同じ内容に保つ（正は `../Routine/impl/src/ghstore.js`）。`HomeDrill` は `drill/` 配下だけに書き、`routine/`・`piano/` には書かない。
5. **画面に出る文字列は日本語（ほどほどに漢字）**、コード・コメント・ログは英語。プリント上の小1向け問題文は平仮名中心（未習漢字を使わない）、小3向けは小3までの漢字を使う。
6. **単位**: 日付は `YYYY-MM-DD`（端末の現地時間＝日本時間）、点数は 0〜100 の整数、更新日時は ISO 8601（UTC）または epoch ms（スキーマごとに明記）。
7. **保存先との境界は `ghstore.js` と `sync.js` だけ。** `core.js`・`qr.js`・`kanji-data.js`・`sync.js`・`ghstore.js` は DOM・localStorage を触らない。トークンは GitHub（`api.github.com`、テスト時は `localhost`）以外に送らない。

## SSOT（単一の真実）

- 値の正は **`spec/` の Markdown**。`impl/` はそこから転記する。食い違えば **`spec/` を正**とする。
- 発見は実装・実機から始まってもよいが、**`spec/` に書き戻すまで「完了」ではない**（逆流は `STATUS.md` 経由で正規化）。

## Git 運用

- git は必須。**worktree は使わない**（単一作業ツリーで直列）。
- 作業ブランチは **`vX.Y` 形式**（次の版番号）。`claude/...`・`gemini/...` の自動命名は使わない。
- 完了時：`git switch main` → `git merge --no-ff vX.Y -m "Merge vX.Y (要約)"` → `git tag vX.Y` → `git branch -d vX.Y`。
- **push は Ken に言われたときだけ。**
- コミットの作者は local 設定（GitHub noreply）のまま。コミットメッセージは英語（`Routine` と同じ慣習）。
- GitHub Pages は `main` への push で `.github/workflows/pages.yml` がテスト実行後に `impl/src/` を公開する。

## 仕様 ↔ 実装の対応（doc ↔ impl）

| spec（正） | impl | テスト |
|---|---|---|
| `software.md` §設定値 | `impl/src/config.js` | `impl/tests/core.test.js` |
| `software.md` §データ・GitHub API | `impl/src/ghstore.js`, `impl/src/sync.js` | `impl/tests/sync.test.js`（偽の GitHub） |
| `software.md` §自動出題・復習更新・集計 | `impl/src/core.js` | `impl/tests/core.test.js` |
| `software.md` §漢字データ | `impl/src/kanji-data.js` | `impl/tests/core.test.js`（配当漢字80字/200字の完全性検査） |
| `software.md` §QRコード生成 | `impl/src/qr.js` | `impl/tests/qr.test.js` |
| `software.md` §画面①〜④・A4印刷 | `impl/src/index.html`, `style.css`, `app.js` | `impl/tests/mock-server.js` でブラウザ確認 |

**Mock-first**：保存先は `impl/tests/fake-github.js`（テキスト＋バイナリ JPEG の読み書き・sha 検査・認証つき）。単体テストもブラウザ確認もネットワークなしで走る。

## 何を読めば何が分かるか

| 知りたいこと | 読むファイル |
|---|---|
| なぜ作るか・目標値・NFR | `spec/requirements.md` |
| 用語 | `spec/glossary.md` |
| 振る舞い＋作り方＋受入 | `spec/software.md` |
| なぜそう決めたか | `spec/decisions/ADR-*.md` |
| 公開・初期設定の手順 | `docs/setup.md` |
| 今どこ・次に何を | `STATUS.md` |

## 技術スタック（確定）

- 言語: JavaScript（ES2020、ブラウザ）、HTML、CSS。ビルド・フレームワークなし
- 保存先: GitHub の非公開リポジトリ（`Routine-data`）＋GitHub REST API＋fine-grained personal access token（`Routine`・`piano-log` と共有）
- 配信: GitHub Pages（GitHub Actions で `impl/src/` を公開）
- テスト: Node.js 20+ の `node --test`
- QR 生成: 依存なしの純 JS モジュール（`impl/src/qr.js`）。QR 読み取り: ブラウザ標準 `BarcodeDetector`＋同梱 `impl/src/vendor/jsQR.js`（Apache-2.0、iPad Safari オフライン対応・写真からの読取対応）＋プリントID手入力／最近の印刷履歴 1タップ選択
- 対象: PC Chrome/Edge（A4印刷）、iPad Safari、Pixel 10 Chrome

## ビルド・実行・テスト

- `node --test "impl/tests/*.test.js"` で全単体テスト実行
- `node impl/tests/mock-server.js --demo` でローカル起動（`http://localhost:8765/`、偽の `Routine-data` つき）
- `node impl/tests/mock-server.js --demo --mount routine=../Routine/impl/src` で `HomeDrill` と `Routine` を同じ偽リポジトリ上で連携確認

## スタイル

- `core.js`・`qr.js` は純粋関数。日付・設定・進捗は引数で受け取る。
- 画面は `app.js` の `h()` で要素を組み立てる（`innerHTML` にユーザー入力や保存データの文字列を入れない）。

## 運用ループ（プランモードの代替）

1. 開始：本ファイル（自動）＋ `STATUS.md`（次タスク）＋ `README.md` 索引から該当 spec を読む。
2. behavior 仕様が無ければ、**先に `spec/software.md` に Acceptance 付きで書く**＝これが計画。
3. `impl/` で実装。Acceptance を単体テストに翻訳。
4. 終了：`STATUS.md` 更新（done／次／再開点／担当 AI）、必要なら ADR、確定した値を `spec/` に**書き戻す**。
