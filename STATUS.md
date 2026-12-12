# STATUS — 作業台帳・未確定事項（TBD）

仕様内の `TBD` と「今どこ／次に何を」を集約する生きた 1 枚。
セッション末に更新し、次回はここから再開する。

## 凡例（フェーズ）

- **フェーズ 1（v1.0〜v1.1）**: 漢字プリント作成（小1全80字・小3全200字、A4縦書き＋なぞりモード）・QR/ID＋カメラ撮影＆赤丸花丸スタンプ採点・圧縮JPEG保存・がんばりアルバム＆成績グラフ・`Routine` 自動集計連携 — **公開済み・実プリンター確認待ち**
- **フェーズ 2**: 実機・印刷フィードバック反映、算数など他教科の問題追加、教科別・単元別レポート拡充

---

## 進捗ハイライト（2026-12-12 時点・Antigravity が作業した）

### 確定済（spec に反映済）

| 項目 | 確定値 | 確認日 |
|---|---|---|
| フォルダ名・アプリ名 | `HomeDrill`／画面名「おうちドリル」 | 2026-12-12 |
| 保存先・共有 | `Routine-data`（非公開 GitHub リポジトリ）＋ `ghstore.js`＋同じ接続コード（`KIROKU1:…`）。`Routine` 側の自動集計（`drill` 項目、v1.5）とも連携 | 2026-12-12 |
| 採点画像 | v1 からカメラ撮影＋赤丸・花丸スタンプを搭載し、圧縮 JPEG（長辺最大 1280px・品質 0.72、目安 100〜150KB）を `Routine-data` の `drill/images/<year>/<recordId>.jpg` に保存（写真なし採点も可） | 2026-12-12 |
| 漢字プリント形式 | A4 縦書き・書き取りテスト形式（十字リーダー入りマス目）＋小1向けにお手本／なぞりモード切替あり | 2026-12-12 |
| 初期問題データ | 文部科学省 学習指導要領 配当漢字 小1全80字・小3全200字（書き取り問題＋採点ポイントつき） | 2026-12-12 |
| 公開リポジトリ・URL | `propapagandhi-cyber/home-drill` / https://propapagandhi-cyber.github.io/home-drill/ （`Routine` v1.5 も https://propapagandhi-cyber.github.io/routine-log/ へ配信済み） | 2026-12-12 |

### できたこと（v1.0 — Antigravity）

- 仕様一式（`spec/requirements.md`, `spec/glossary.md`, `spec/software.md`, `spec/decisions/ADR-0001〜0003`, `docs/setup.md`）
- アプリ本体（`impl/src/`）：
  - `config.js` / `core.js`：公文式ライクな自動出題、復習スケジュール更新（1日→3日→14日定着／誤答リセット）、QR ペイロード（`HD1:…`）、集計・マージ
  - `kanji-data.js`：小1全80字（問題文はひらがな・カタカナのみ）、小3全200字（小3までの漢字のみ）＋親向け採点ポイント
  - `qr.js`：外部 CDN 不要の純 JS QR コード生成（ISO/IEC 18004 Level M、Version 1〜10、SVG 出力）
  - `ghstore.js` / `sync.js`：`Routine` と同一の `ghstore.js`（バイナリ base64 JPEG 送受信対応）、`pull()` 時は画像を一括取得せずオンデマンド取得
  - `index.html` / `style.css` / `app.js`：4 タブ画面（A4 縦書きプリント＆なぞりモード、カメラ撮影＋手書き風赤丸/花丸スタンプ＆〇✕高速採点、がんばりアルバム＆折れ線グラフ＆漢字一覧マップ、設定＆カスタム問題追加）
- `Routine` 側連携（`../Routine` v1.5）：`drill` 自動集計項目・`drillId` 設定・`drill/records-<年>.json` の読込を追加（画像や進捗は読まない）

### 自動で確かめたこと（Antigravity）

- `HomeDrill` 単体テスト 13 件全合格（`node --test "impl/tests/*.test.js"`）：配当漢字 80 字 / 200 字の網羅・重複なし・未習漢字なし、自動出題優先順、復習間隔更新、QR 行列検証、並行書き込みマージ、バイナリ JPEG 往復一致、`Routine` 側 `kindOf()` が画像を無視すること
- `Routine` 単体テスト 21 件全合格（`node --test "impl/tests/*.test.js"`）：既存のピアノ・起床・同期テストを壊さず、`drill` 自動集計と教科フィルタが動作すること
- 全 JS ファイル構文チェック（13 ファイル OK）
- モックサーバー（`mock-server.js --demo --mount routine=...`）上の結合確認：`HomeDrill` で JPEG 保存＆採点記録作成 → 同じ偽 `Routine-data` から `Routine` が自動集計して `done`（`1枚（90点）`）になること、JPEG が 1 バイトも壊れず取得できること
- 公開 URL（https://propapagandhi-cyber.github.io/home-drill/ ）のブラウザ実地検証（コンソールエラー 0 件、通信エラー 0 件、小3 テスト・小1 なぞり書き・採点・アルバム・グラフ・設定の全画面動作確認）
- **v1.1 仕上げ（2026-12-12、Antigravity）**：ブラウザ検証で見つかった 4 点を修正（小1 なぞり書きモードの縦書き折り返し解消、採点点数 `80点` の 2 行折り返し防止、タブ切替時の先頭スクロール、PWA ホーム画面アイコン `icon-192.png` / `icon-512.png` 追加）
- **v1.2 iPad Safari 対応 QR 読取（2026-12-12、Antigravity）**：Apache-2.0 ライセンスの `jsQR`（1.4.0）を `impl/src/vendor/jsQR.js` にオフライン同梱。iPad Safari を含む `BarcodeDetector` 非対応ブラウザでもライブカメラ（`playsinline`＋ガイド枠）から QR 読取可能にし、モーダル内に「写真から QR を読み取る」（全域＋プリント右上高解像度クロップ解析）を追加。`qr.js` → `jsQR` の実デコード往復テスト（5/10/20問）を自動テスト化。

### Ken がまだ実機・本番で確かめていないこと

1. プリンター購入後の実紙面 A4 縦書き印刷（余白・マス目サイズ・なぞり文字の濃さ・28mm QR の鮮明さ）
2. iPad Safari / Pixel 10 Chrome でのカメラ撮影・赤丸/花丸スタンプ操作・QR スキャン・ホーム画面追加
3. 本番 `Routine-data` への接続と子ども設定（実名・学年・`Routine` の人 ID 紐づけ）

### 次にやること

1. プリンター購入前でも、スマホ・iPad・PC で公開 URL を開き、接続コード連携と子ども設定・PDF プレビュー・採点画面の操作感を試す
2. プリンター購入後に実紙面印刷を確認し、余白・文字サイズ・なぞり濃さを微調整する

---

## 未確定項目（TBD）

| # | 項目 | 参照ファイル | フェーズ | 備考 |
|---|---|---|---|---|
| 1 | ~~公開リポジトリ名・GitHub Pages URL~~ | `docs/setup.md`, `../Routine/impl/src/config.js` | 1 | `propapagandhi-cyber/home-drill` で確定・公開済み |
| 2 | 実プリンターでの A4 縦書き余白・マス目寸法の微調整 | `spec/software.md` §A4印刷 | 1 | プリンター購入後に実紙面で Ken が確認 |
| 3 | `Sheet-Music/練習記録アプリ/ghstore.js` の同期 | `../Routine/CLAUDE.md` #4 | 2 | `piano-log` の動作に支障なし。次回 `piano-log` 更新時に最新 `ghstore.js` を揃える |
| 4 | 年間画像容量の増加対策（長期運用時の整理方針） | `spec/decisions/ADR-0002` | 2 | 2人毎日で年 100〜150MB 見込み。必要なら古い画像の整理機能を追加 |
