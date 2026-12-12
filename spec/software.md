---
title: Software Spec
status: confirmed
updated: 2026-12-12
owner: Ken
---

# ソフトウェア仕様（WHAT ＋ HOW）

## アーキテクチャ概要

ビルド不要の静的 Web アプリ（ES2020 Vanilla JS / HTML / CSS）。GitHub Pages から配信し、データは `Routine`・`piano-log` と共通の非公開リポジトリ（`Routine-data`）の `drill/` 配下に保存する（→ ADR-0002）。

### レイヤ構成

```
UI 層        index.html / style.css / app.js   4タブ画面・A4縦書きプリント・Canvas赤丸採点・グラフ描画
   │
ロジック層   core.js                           出題選定・復習間隔更新・QR文字列解析・集計・Routine集計互換（DOM不使用）
             qr.js                             依存なしの純JS QRコード行列＆SVG生成（DOM不使用）
             vendor/jsQR.js                    同梱の純JS QRデコーダ（Apache-2.0、iPad Safari 向けオフライン読取用）
             kanji-data.js                     配当漢字マスターデータ（小1:80字、小3:200字）
   │
設定         config.js                         既定値（復習間隔、問題数範囲、画像圧縮サイズ、スタンプ寸法など）
   │
保存先境界   sync.js                           drill/ 配下の読み書き・レコード単位マージ・JPEG画像アップロード/取得
             ghstore.js                        GitHub REST API（Routine・piano-logと同一ファイル）
             localStorage                      端末内キャッシュ・接続コード・未送信データ
```

### 既定値（`impl/src/config.js`）

| キー | 既定値 | 意味 |
|---|---|---|
| `appName` | `おうちドリル` | 画面タイトル |
| `defaultChildren` | `[{ id:'p2', name:'長男', grade:3, color:1, routineId:'p2' }, { id:'p3', name:'次男', grade:1, color:2, routineId:'p3' }]` | 未接続時の初期子ども（実名は入れない） |
| `subjects` | `[{ id:'kanji', name:'漢字' }, { id:'math', name:'算数' }]` | 教科一覧（v1 の内蔵問題は `kanji`） |
| `grades` | `[1, 3]` | 初期対応学年（カスタム問題で他学年も許容） |
| `defaultQuestionCount` | `10` | 既定問題数 |
| `minQuestionCount` / `maxQuestionCount` | `5` / `20` | 問題数の選択範囲 |
| `reviewSchedule` | 誤答回数別の復習間隔テーブル（`wrong0`: 7日→2連続定着 / `wrong1`: 誤答3日→7→14→3連続定着 / `wrong2`: 誤答2日→4→10→3連続定着 / `wrong3Plus`: 誤答1日→2→5→14→4連続定着、定着後再確認30日） | 当日5回練習前提の適応型復習間隔 |
| `maxReviewRatio` | `0.6`（10問中 最大6問まで復習、未出題が残る間は最低4問を新規確保） | 1枚あたりの復習枠上限 |
| `practiceGridCols` / `practiceGridRows` | `12` / `5`（計60マス、十字リーダー入り） | プリント下部の「まちがえた字 5回れんしゅう」自由グリッド |
| `imageMaxLongEdge` | `1280` | 採点済み JPEG の長辺最大ピクセル |
| `imageJpegQuality` | `0.72` | 採点済み JPEG の圧縮品質（目安 100〜150KB） |
| `stampSizes` | `{ sm: 22, md: 36, lg: 52 }` | Canvas 基準座標（1280px 基準）でのスタンプ半径 |
| `printCodeLength` | `4` | 短いプリント ID の文字数（紛らわしい文字 `0/O/1/I/L` を除外） |

---

## データ仕様（`Routine-data` の `drill/` 配下）

`HomeDrill` は `drill/` 配下のみに書き込む。`routine/`・`piano/` には一切書き込まない。

| パス | 中身 | `Routine` が読むか |
|---|---|---|
| `drill/settings.json` | 子ども設定・利用開始日 `since` | 読む |
| `drill/records-<年>.json` | 採点済みプリントの記録（1 枚 1 行） | 読む |
| `drill/prints-<年>.json` | 印刷履歴（QR 復元・履歴選択用、1 枚 1 行） | 読まない |
| `drill/progress-<childId>.json` | 子どもごとの問題別進捗（復習スケジュール） | 読まない |
| `drill/custom-problems.json` | 親が追加・編集したカスタム問題 | 読まない |
| `drill/images/<年>/<recordId>.jpg` | 採点済み圧縮 JPEG（バイナリ base64） | 読まない |

### 1. `drill/settings.json`

```json
{
 "schema": 1,
 "updatedAt": 1734000000000,
 "since": "2026-12-12",
 "children": [
  { "id": "p2", "name": "長男", "grade": 3, "color": 1, "routineId": "p2" },
  { "id": "p3", "name": "次男", "grade": 1, "color": 2, "routineId": "p3" }
 ]
}
```

### 2. `drill/records-<年>.json`（1 枚 1 行、日付＋ID 順）

```json
{
"schema": 1,
"year": 2026,
"records": [
{"id":"r_20261212_A7K3","date":"2026-12-12","childId":"p2","subject":"kanji","grade":3,"mode":"test","printId":"p_20261212_A7K3","printCode":"A7K3","score":90,"correct":9,"total":10,"results":{"k3-001":true,"k3-002":false},"imagePath":"drill/images/2026/r_20261212_A7K3.jpg","comment":"よくできました！","savedAt":"2026-12-12T08:30:00.000Z"}
]
}
```

- `imagePath` は写真なしで採点した場合 `""`。
- 削除は論理削除（`deleted: true` ＋ `savedAt` 更新）またはマージ時の `savedAt` 後勝ち。

### 3. `drill/prints-<年>.json`

```json
{
"schema": 1,
"year": 2026,
"prints": [
{"id":"p_20261212_A7K3","code":"A7K3","date":"2026-12-12","childId":"p2","subject":"kanji","grade":3,"mode":"test","unit":"","problemIds":["k3-001","k3-002"],"gradedRecordId":"","createdAt":"2026-12-12T08:00:00.000Z"}
]
}
```

### 4. `drill/progress-<childId>.json`

```json
{
 "schema": 1,
 "childId": "p2",
 "updatedAt": 1734000000000,
 "items": {
  "k3-001": { "status": "review", "streak": 1, "wrongCount": 0, "lastDate": "2026-12-12", "nextReviewDate": "2026-12-13", "updatedAt": "2026-12-12T08:30:00.000Z" }
 }
}
```

- マージは問題 ID 単位で `updatedAt` が新しい方を残す。

### 5. `drill/custom-problems.json`

```json
{
 "schema": 1,
 "updatedAt": 1734000000000,
 "problems": [
  { "id": "c-001", "subject": "kanji", "grade": 3, "unit": "カスタム", "kanji": "漢", "reading": "かんじ", "prompt": "[かんじ]の テスト。", "answer": "漢字", "tip": "バランスに注意" }
 ]
}
```

---

## 振る舞い（behaviors）

### 1. 適応型自動出題（`core.js`: `selectProblems` / `selectProblemsWithMeta`）

- **satisfies**: R-2, R-3
- **入力**: 対象問題リスト（教科・学年・単元で絞り込み済み）、子どもの進捗マップ、問題数 `count`、今日の日付 `today`、乱数関数 `rng`、`config`
- **優先順位と復習上限**:
  1. 復習候補プール：`status === 'review'` かつ `nextReviewDate <= today`（`wrongCount` が多い順 → `nextReviewDate` が古い順）＋ `status === 'mastered'` かつ `nextReviewDate <= today`（古い順）。
  2. 未出題（`unseen`）が残っている間、復習候補から採る上限は `Math.floor(count * config.maxReviewRatio)`（10問時は最大6問）とし、残りを未出題（単元順）から補充する。
  3. それでも `count` に満たない場合、余った復習候補 → 将来の `review`（期限が近い順）→ 残りの `mastered`（ランダム）で補充する。
  4. `selectProblemsWithMeta()` は出題配列に加えて内訳 `{ weakReview, checkReview, unseen, extra }` を返す。
- **Acceptance**:
  1. 期限到来の `review` 問題が `wrongCount` の多い順に優先される
  2. 未出題が十分あるとき、10 問中の復習枠は最大 6 問に抑えられ、最低 4 問は新規（未出題）が入る
  3. 復習待ちが 0 問のとき、未出題から 10 問すべて新規で選ばれる
  4. すべて出題済みで期限到来が足りない場合、`mastered` 問題から重複なく補充される

### 2. 適応型復習スケジュール更新（`core.js`: `applyGrading`）

- **satisfies**: R-10
- **前提**: 間違えた問題は当日プリント下部の 60 マス欄で 5 回練習するため、初回ミス直後の翌日出題を避け、誤答回数に応じて間隔と定着ハードルを調整する（値はすべて `config.js` の `reviewSchedule` から読む）。
- **ルール**（`w = wrongCount`、`masteredDays = 30`）：
  - **誤答 0 回（`w === 0`）**:
    - 正解：`streak=1` → 7日後（`review`）、`streak>=2` → 30日後（`mastered`）
  - **誤答 1 回（`w === 1`）**:
    - 不正解時：3日後（`review`）
    - 正解：`streak=1` → 7日後、`streak=2` → 14日後、`streak>=3` → 30日後（`mastered`）
  - **誤答 2 回（`w === 2`）**:
    - 不正解時：2日後（`review`）
    - 正解：`streak=1` → 4日後、`streak=2` → 10日後、`streak>=3` → 30日後（`mastered`）
  - **誤答 3 回以上（`w >= 3`・苦手漢字）**:
    - 不正解時：翌日（1日後、`review`）
    - 正解：`streak=1` → 2日後、`streak=2` → 5日後、`streak=3` → 14日後、`streak>=4` → 30日後（`mastered`）
  - どちらも `lastDate = today`、`updatedAt = nowIso` を記録する。
- **Acceptance**:
  1. 初見正解（`wrongCount=0`）→ 7日後（`review`）、2連続正解 → 30日後（`mastered`）
  2. 1回誤答（`wrongCount=1`）→ 3日後、以降正解 7日後 → 14日後 → 3連続で 30日後（`mastered`）
  3. 2回誤答（`wrongCount=2`）→ 2日後、以降正解 4日後 → 10日後 → 3連続で 30日後（`mastered`）
  4. 3回誤答（`wrongCount=3`）→ 翌日（1日後）、以降正解 2日後 → 5日後 → 14日後 → 4連続で 30日後（`mastered`）

### 3. 漢字問題マスターデータ（`kanji-data.js`）

- **satisfies**: R-6, R-24
- **仕様**:
  - 小学 1 年生：学習指導要領（2020年全面実施）配当漢字 **全 80 字**（`k1-001`〜`k1-080`）
  - 小学 3 年生：学習指導要領（2020年全面実施）配当漢字 **全 200 字**（`k3-001`〜`k3-200`）
  - 送り仮名がある動詞・形容詞は**送り仮名まで含めた全文字**を `answer`（および `prompt` の `[...]`）に含める（例：`[みじかい]` → `短い`、`[おおきい]` → `大きい`）。
  - 既習漢字のみで構成される熟語（例：小3 の `漢字`・`勉強`・`宿題` 等）は 2〜3 文字まとめて `answer` に含める。全問題の `answer` 長は A4 1段縦書きに収まる 1〜3 文字（最大4文字）とする。
  - 小 1 の `prompt` には `[...]` 外に未習漢字を置かず、ひらがな・カタカナ中心で読める文にする。小 3 の `prompt`・`answer` には小 3 までの配当漢字のみを使う。
- **Acceptance**:
  1. 小 1 の問題集合に含まれる `kanji` が公式 80 字と完全一致（重複なし・欠落なし）
  2. 小 3 の問題集合に含まれる `kanji` が公式 200 字と完全一致（重複なし・欠落なし）
  3. 全問題に空でない `prompt`（`[reading]` を含む）・`answer`（1〜4文字で `kanji` を含む）・`tip` があり、学年を超える未習漢字が `prompt` および `answer` に含まれない

### 4. QR ペイロード生成・復元と A4 縦書き印刷（`core.js`, `qr.js`, `app.js`, `style.css`）

- **satisfies**: R-4, R-5, R-7, R-25
- **QR ペイロード形式**:
  - `HD1:<code >|<childId>|<subject>|<grade>|<mode>|<problemIdsカンマ区切り>`
  - 例: `HD1:A7K3|p2|kanji|3|test|k3-001,k3-002,...`
  - `qr.js` が純 JS で Version 1〜10（誤り訂正レベル M）の QR マトリクスと SVG を生成し、印刷時に 28mm × 28mm 以上で配置する。
  - QR 下部に短い英数字 4 桁のプリント ID（`ID: A7K3`）を併記し、QR 読込失敗時も手入力または最近の印刷履歴から 1 タップで復元できる。
- **A4 縦書き印刷（`@media print`）**:
  - `@page { size: A4 portrait; margin: 10mm; }`
  - 画面のナビ・設定ボタン等を非表示にし、プリントシート本体のみを A4 縦 1 枚に収める。
  - 上部ヘッダー：タイトル・日付欄・名前欄・点数欄・QRコード＋ID。
  - 問題エリア（かきとりテスト・10 問標準）：`writing-mode: vertical-rl` の **1 段 × 10 列**（右から左へ `(1)`〜`(10)`）。各問の解答欄は、文字数や送り仮名の長さがヒントにならないよう、全問共通の**仕切りなし縦長 1 枠**（幅 `14.5mm` × 高さ `46mm`、縦の中心点線ガイドのみ）とする。11 問以上時は 2 段に自動切替。
  - 下部「まちがえた字を 5 回れんしゅうしよう！」エリア（かきとりテスト）：**60 マス自由グリッド（12 列 × 5 行・十字リーダー入り、右端に薄い 1〜5 の行番号つき）**を配置する。
  - **なぞりモード（`mode === 'trace'`）**: 小 1 向けの練習用。2 段 × 5 列のゆったり構成で、各問の中に「お手本（薄い灰色文字のなぞりマス）」列と「自分で書く（白紙マス）」列を左右に並べる。
  - 印刷時の QR 読取（採点画面）：
    - ライブカメラ（`getUserMedia` + `playsinline`/`muted`、`facingMode: { ideal: 'environment' }`）：`BarcodeDetector` 対応端末（Pixel 10 Chrome 等）はネイティブ検出、非対応端末（**iPad Safari** 等）は同梱の `vendor/jsQR.js` でオフスクリーン Canvas から連続スキャンする（外部 CDN 不要・オフライン動作）。
    - 補助経路としてモーダル内に「写真から QR を読み取る」ボタン（ネイティブカメラ撮影／写真選択 → 全域およびプリント右上クロップで `jsQR` 解析）、4 桁プリント ID 手入力、最近の印刷履歴 1 タップ選択を備える。
- **Acceptance**:
  1. `encodePrintPayload` → `parsePrintPayload` の往復で `code`, `childId`, `subject`, `grade`, `mode`, `problemIds` が完全一致する
  2. `qr.js` が 5〜20 問のペイロードに対して生成した QR マトリクスを、同梱 `jsQR` で実際にデコードして元のペイロードと完全一致する
  3. 印刷ボタン押下時にプリント履歴（`prints`）へ自動記録される

### 5. カメラ撮影・赤丸/花丸スタンプ採点＆圧縮保存（`app.js`, `sync.js`）

- **satisfies**: R-7, R-8, R-9, R-12, R-23
- **フロー**:
  1. プリントを呼び出す（最近の印刷履歴 1 タップ／プリント ID 入力／QR スキャン）。
  2. 解答リストを初期全問「〇」で表示（各問題に正解漢字と親向け採点ポイント `tip` を表示）。間違えた問題だけタップして「✕」にする。
  3. 任意でプリント写真を撮影／選択し、HTML5 Canvas（長辺 1280px 基準）に描画。
  4. 写真上をタップ／クリックすると手書き風の赤いスタンプ（`〇`・`✓`・`✕`、サイズ `小/中/大`）を押せる。1 つ戻す（Undo）・やり直し可能。
  5. 「採点確定」で Canvas 右上に点数（例：`90点`）と手書き風の大きな赤花丸（100 点時は二重花びらの豪華花丸＋「まんてん！」）を自動合成し、親コメントを入力して保存。
  6. 画像は JPEG（長辺最大 1280px・品質 0.72）に圧縮して `drill/images/<年>/<recordId>.jpg` に保存し、同時に `records`・`progress`・`prints` を更新・同期する。
  7. 写真なしの場合は画像保存をスキップし、`records`・`progress`・`prints` のみ保存する。
- **Acceptance**:
  1. 10 問中 9 問正解 → `score: 90, correct: 9, total: 10`
  2. 写真あり採点で圧縮 JPEG が `drill/images/<年>/<recordId>.jpg` に書き込まれ、後からバイナリ取得して表示できる
  3. 写真なし採点でも記録・進捗が保存され、自動出題に即時反映される

### 6. がんばりアルバム＆成績グラフ（`app.js`, `core.js`）

- **satisfies**: R-11, R-24
- **仕様**:
  - 子ども切替タブ＋教科・学年フィルタ。
  - 定着度ゲージ：全問題に対する「定着済み（緑）／復習中（黄）／未出題（灰）」の割合と件数。
  - 成績推移グラフ：直近の採点履歴（日付 × 点数）を Canvas に折れ線グラフ描画（外部ライブラリ不使用）。
  - がんばりアルバム：採点済みプリントを新しい順のカード一覧で表示（日付・点数・コメント・サムネイル）。タップで拡大モーダル表示（未キャッシュ画像は `Routine-data` からオンデマンド取得）。

### 7. 同期とマージ（`sync.js`, `ghstore.js`）

- **satisfies**: R-12, R-13, R-21, R-25
- **仕様**:
  - 接続コード（`KIROKU1:…`）は `Routine`・`piano-log` と完全互換。URL ハッシュ `#c=KIROKU1:…` での設定用リンクに対応（読込後にアドレス欄から除去）。
  - `pull()` は `drill/settings.json`・`drill/records-*.json`・`drill/prints-*.json`・`drill/progress-*.json`・`drill/custom-problems.json` のうち sha が変わったものだけを読む。`drill/images/...` は一覧のパス確認のみで、表示時にオンデマンドで `blobBase64(sha)` 取得する（初回同期を軽く保つ）。
  - `pushRecord()`・`pushProgress()`・`pushPrint()`・`pushSettings()`・`pushCustomProblems()` はすべて `store.update()` による楽観ロック＋レコード単位後勝ちマージ。
  - `uploadImage(path, base64Jpeg)` は `store.writeBase64(path, base64Jpeg, sha, msg)` でバイナリ JPEG をそのまま書き込む。
- **Acceptance**:
  1. 2 端末が同時に別々の採点記録・進捗を書き込んでも両方がマージされて残る
  2. `pull()` は画像ファイルを一括ダウンロードせず、要求した画像だけ `loadImage()` で取得する
  3. `writeBase64` → `blobBase64` の往復でバイナリ JPEG データが 1 バイトも壊れない

### 8. `Routine`（習慣きろく）との自動集計連携（`Routine` v1.5 側）

- **satisfies**: R-13
- **仕様**:
  - `GHStore.Layout` に `drillSettings`（`drill/settings.json`）と `drillYear`（`drill/records-<年>.json`）を追加（既存 4 種は不変）。`drill/images/` 等は `Routine` の `kindOf()` 対象外として無視する。
  - `Routine` の項目タイプに `drill`（`ドリル（自動）`、`goalCount`: 1 日の目標枚数、既定 1、`subject`: 任意フィルタ）を追加し、人設定に `drillId` を追加。
  - 対象日に採点済みプリントが `goalCount` 枚以上なら自動で `done`（値: 例 `1枚（90点）`）、過去日で未達なら `fail`、今日で未達なら未入力（途中）。ピアノ自動集計と同じルール（利用開始日 `since` 以前や手動記録との共存）。
- **Acceptance**:
  1. `HomeDrill` が `drill/records-2026.json` に書いた記録を `Routine` の `sync.pull()` が読み込み、該当する子どもの `drill` 項目を自動で `done` に判定する
  2. `Routine` は `drill/images/...` を読み込まない
  3. 既存の `piano`・`time`・`choice` の動作とテストが一切壊れない
