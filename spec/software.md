---
title: Software Spec
status: confirmed
updated: 2026-12-19
owner: Ken
---

# ソフトウェア仕様（WHAT ＋ HOW）

## アーキテクチャ概要

ビルド不要の静的 Web アプリ（ES2020 Vanilla JS / HTML / CSS）。GitHub Pages から配信し、データは `Routine`・`piano-log` と共通の非公開リポジトリ（`Routine-data`）の `drill/` 配下に保存する（→ ADR-0002）。

### レイヤ構成

```
UI 層        index.html / style.css / app.js   4タブ画面・A4縦書きプリント・写真＆満点花丸採点・子ども向け解答＆書き順ビュー・グラフ描画
   │
ロジック層   core.js                           出題選定・復習間隔更新＆再構築・QR文字列解析・集計・お小遣い計算（DOM不使用）
             calendar.js                       日本の祝日判定（Routine・piano-log と同一ロジック、平日/休日目標切替用）
             qr.js                             依存なしの純JS QRコード行列＆SVG生成（DOM不使用）
             vendor/jsQR.js                    同梱の純JS QRデコーダ（Apache-2.0、iPad Safari 向けオフライン読取用）
             vendor/kanji-strokes.js           同梱の漢字・仮名筆順 SVG パス＆画順番号座標（KanjiVG CC BY-SA 3.0 由来、オフライン対応）
             kanji-data.js                     配当漢字マスターデータ（小1:80字、小3:200字）
   │
設定         config.js                         既定値（復習間隔、問題数範囲、画像圧縮サイズなど）
   │
保存先境界   sync.js                           drill/ 配下の読み書き・レコード単位マージ・JPEG画像アップロード/取得
             ghstore.js                        GitHub REST API（Routine・piano-logと同一ファイル）
             localStorage                      端末内キャッシュ・接続コード・未送信データ
```

### 既定値（`impl/src/config.js`）

| キー | 既定値 | 意味 |
|---|---|---|
| `appName` | `おうちドリル` | 画面タイトル |
| `defaultChildren` | `[{ id:'p2', name:'長男', grade:3, color:1, routineId:'p2', goalW:1, goalH:1 }, { id:'p3', name:'次男', grade:1, color:2, routineId:'p3', goalW:1, goalH:1 }]` | 未接続時の初期子ども（実名は入れない。`goalW`/`goalH` は平日/休日の目標枚数） |
| `subjects` | `[{ id:'kanji', name:'漢字', short:'漢' }, { id:'math', name:'算数', short:'算' }, { id:'japanese', name:'国語', short:'国' }, { id:'science', name:'理科', short:'理' }, { id:'social', name:'社会', short:'社' }, { id:'english', name:'英語', short:'英' }]` | 教科一覧（v1 の内蔵プリント問題は `kanji`、かんたん記録は全教科対応） |
| `allowance` | `{ defaultYen:[100,200,300,400,500], maxSteps:12, parentPass:'123', usePianoSick:true }` | お小遣いの既定金額テーブル・上限・大人画面の簡易パスワード・ピアノ体調不良日連動の既定値 |
| `grades` | `[1, 3]` | 初期対応学年（カスタム問題で他学年も許容） |
| `defaultQuestionCount` | `10` | 既定問題数 |
| `minQuestionCount` / `maxQuestionCount` | `5` / `20` | 問題数の選択範囲 |
| `reviewSchedule` | 誤答回数別の復習間隔テーブル（`wrong0`: 7日→2連続定着 / `wrong1`: 誤答3日→7→14→3連続定着 / `wrong2`: 誤答2日→4→10→3連続定着 / `wrong3Plus`: 誤答1日→2→5→14→4連続定着、定着後再確認30日） | 当日5回練習前提の適応型復習間隔 |
| `maxReviewRatio` | `0.6`（10問中 最大6問まで復習、未出題が残る間は最低4問を新規確保） | 1枚あたりの復習枠上限 |
| `practiceGridCols` / `practiceGridRows` | `12` / `5`（計60マス、十字リーダー入り） | プリント下部の「まちがえた字 5回れんしゅう」自由グリッド |
| `imageMaxLongEdge` | `1280` | 採点済み JPEG の長辺最大ピクセル |
| `imageJpegQuality` | `0.72` | 採点済み JPEG の圧縮品質（目安 100〜150KB） |
| `defaultShowNameOnPrint` | `true` | プリントの「なまえを印字する」既定値（取り違え防止のため既定 ON） |
| `pendingPrintDays` | `7` | 自動出題で重複回避の対象とする未採点プリントの日数（直近 7 日間） |
| `printCodeLength` | `4` | 短いプリント ID の文字数（紛らわしい文字 `0/O/1/I/L` を除外） |
| `printNumberPrefix` | `No.` | プリント連番の表示接頭辞（子どもごと・教科ごとに 1 から自動採番） |

---

## データ仕様（`Routine-data` の `drill/` 配下）

`HomeDrill` は `drill/` 配下のみに書き込む。`routine/`・`piano/` には一切書き込まない。

| パス | 中身 | `Routine` が読むか |
|---|---|---|
| `drill/settings.json` | 子ども設定（平日/休日目標枚数含む）・体調不良日 `sick`・利用開始日 `since` | 読む |
| `drill/records-<年>.json` | 採点済みプリント・かんたん記録（1 件 1 行、`subject`/`sheets` を含む） | 読む |
| `drill/allowance.json` | ドリルのお小遣いルール・確定済み週結果・支払い履歴（`piano/allowance.json` と互換） | 読む（残金表示のみ） |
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
 "sick": { "2026-12-14": ["p2"] },
 "children": [
  { "id": "p2", "name": "長男", "grade": 3, "color": 1, "routineId": "p2", "goalW": 1, "goalH": 1 },
  { "id": "p3", "name": "次男", "grade": 1, "color": 2, "routineId": "p3", "goalW": 1, "goalH": 1 }
 ]
}
```

### 2. `drill/records-<年>.json`（1 枚 1 行、日付＋ID 順）

```json
{
"schema": 1,
"year": 2026,
"records": [
{"id":"r_20261212_A7K3","date":"2026-12-12","childId":"p2","subject":"kanji","grade":3,"mode":"test","printId":"p_20261212_A7K3","printCode":"A7K3","printNo":4,"score":90,"correct":9,"total":10,"results":{"k3-001":true,"k3-002":false},"imagePath":"drill/images/2026/r_20261212_A7K3.jpg","comment":"よくできました！","savedAt":"2026-12-12T08:30:00.000Z"}
]
}
```

- `imagePath` は写真なしで採点した場合 `""`。
- `printNo`（任意・正の整数）はプリント採点時の連番（子ども×教科ごと）。番号導入前の旧プリントやかんたん記録では省略される。
- かんたん記録（印刷なし）は `mode: "quick"`, `sheets: <1以上の整数>`, `score: null`（または任意点数）, `printId: ""`, `printCode: ""`, `results: {}` とする。枚数集計は `sheets || 1` を使う。
- 削除は論理削除（`deleted: true` ＋ `savedAt` 更新）またはマージ時の `savedAt` 後勝ち。

### 2b. `drill/allowance.json`（お小遣い・`piano/allowance.json` と同一スキーマ）

```json
{
"schema": 1,
"rules": { "kids": ["p2", "p3"], "start": "2026-12-14", "yen": [100, 200, 300, 400, 500], "kidYen": {}, "usePianoSick": true, "updatedAt": 1734000000000 },
"weeks": {
"2026-12-14": { "p2": { "ok": true, "done": 7, "goal": 7, "n": 1, "yen": 100 } }
},
"pay": [
{ "id": "pay_1", "date": "2026-12-21", "person": "p2", "yen": 100, "at": "2026-12-21T09:00:00.000Z" }
]
}
```

- `rules.kidYen`（任意）：子ども ID ごとの金額テーブル上書き（空なら共通 `rules.yen` を使用）。
- `rules.usePianoSick`（既定 `true`）：`piano/settings.json` の `sick`（体調不良日）を自動でドリル目標 0 に連動する。

### 3. `drill/prints-<年>.json`

```json
{
"schema": 1,
"year": 2026,
"prints": [
{"id":"p_20261212_A7K3","code":"A7K3","printNo":4,"date":"2026-12-12","childId":"p2","subject":"kanji","grade":3,"mode":"test","unit":"","problemIds":["k3-001","k3-002"],"gradedRecordId":"","createdAt":"2026-12-12T08:00:00.000Z"}
]
}
```

- `printNo`（任意・正の整数）は子ども×教科ごとの通し番号。未採番の旧プリントも件数として引き継ぎ、次の印刷から連番が継続する。
- 印刷キャンセル等で未採点の印刷履歴を取り消した場合は論理削除（`deleted: true` ＋ `updatedAt` 更新）とし、連番・未採点重複回避・最近の印刷履歴のすべてから除外する。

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

### 1. 適応型自動出題（`core.js`: `selectProblems` / `selectProblemsWithMeta` / `pendingPrintProblemIds`）

- **satisfies**: R-2, R-3
- **入力**: 対象問題リスト（教科・学年・単元で絞り込み済み）、子どもの進捗マップ、問題数 `count`、今日の日付 `today`、乱数関数 `rng`、`config`、任意オプション `{ excludeIds }`
- **優先順位と復習上限**:
  1. **未採点プリントの自動重複回避（まとめ印刷対応）**：直近 `config.pendingPrintDays` 日以内（既定 7 日）の該当子どもの有効な未採点プリント（`!p.deleted` かつ `gradedRecordId` 未設定かつ有効な採点記録が存在しないもの）に含まれる問題 ID を `pendingPrintProblemIds()` で抽出し、`excludeIds` として後回しにする。未採点以外の問題だけで `count` 問に満たない場合のみ、後回しにした問題から不足分を補充する。
  2. 復習候補プール：`status === 'review'` かつ `nextReviewDate <= today`（`wrongCount` が多い順 → `nextReviewDate` が古い順）＋ `status === 'mastered'` かつ `nextReviewDate <= today`（古い順）。
  3. 未出題（`unseen`）が残っている間、復習候補から採る上限は `Math.floor(count * config.maxReviewRatio)`（10問時は最大6問）とし、残りを未出題（単元順）から補充する。
  4. それでも `count` に満たない場合、余った復習候補 → 将来の `review`（期限が近い順）→ 残りの `mastered`（ランダム）で補充する。
  5. `selectProblemsWithMeta()` は出題配列に加えて内訳 `{ weakReview, checkReview, unseen, extra }` を返す。
- **Acceptance**:
  1. 期限到来の `review` 問題が `wrongCount` の多い順に優先される
  2. 未出題が十分あるとき、10 問中の復習枠は最大 6 問に抑えられ、最低 4 問は新規（未出題）が入る
  3. 復習待ちが 0 問のとき、未出題から 10 問すべて新規で選ばれる
  4. すべて出題済みで期限到来が足りない場合、`mastered` 問題から重複なく補充される
  5. 未採点の印刷プリントが 1 枚ある状態で次の 10 問を自動出題すると、1 枚目の 10 問を避けて次の 10 問が重複なく選ばれ、残り問題数が不足する場合のみ後回し枠から補充される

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
  - `HD1:<code>|<childId>|<subject>|<grade>|<mode>|<problemIdsカンマ区切り>[|<printNo>]`
  - 例: `HD1:A7K3|p2|kanji|3|test|k3-001,k3-002,...|4`（7 番目の `printNo` は任意。6 項目のみの旧 QR コードとも完全互換）
  - `qr.js` が純 JS で Version 1〜10（誤り訂正レベル M）の QR マトリクスと SVG を生成し、印刷時に 28mm × 28mm 以上で配置する。
  - QR 下部に短い英数字 4 桁のプリント ID（`ID: A7K3`）を併記し、QR 読込失敗時も手入力または最近の印刷履歴から 1 タップで復元できる。
- **プリント番号の自動採番（`core.js`: `nextPrintNumber`, `formatPrintNo`）**:
  - **子どもごと・教科ごと**に 1 から独立採番する（漢字・算数など教科が増えたら新教科は `No.1` から開始）。
  - 番号機能導入前に印刷済みの `printNo` なし履歴は、該当 `(childId, subject)` の件数として引き継ぐ（例：漢字が 3 枚印刷済みなら、次は自動で **`No.4`** から採番）。
  - すでに `printNo` 付きプリントがある場合は「最大の `printNo` ＋ 1」とし、端末間の時刻ズレや手動調整があっても番号が飛んだり重複したりしない。
  - 印刷前のプレビュー再生成だけでは番号を消費せず、「A4 印刷する」押下時に確定・保存する。プリント作成画面の「プリント番号」欄で必要に応じた手動変更もできる。
  - **印刷キャンセル時の再印刷と履歴取消（v1.11）**：
    - ブラウザ標準の `window.print()`（および `afterprint`）はセキュリティ仕様上、利用者が印刷ダイアログで「印刷」と「キャンセル」のどちらを選んだかを JavaScript から取得できない。
    - そのため、印刷ダイアログを開いたあとにキャンセルした場合や紙詰まり時でも困らないよう、以下の 2 つを備える：
      1. **閲覧・再印刷（`core.js`: `buildSheetFromPrint`, `printFromRecord`）**：印刷直後のプリント作成画面ではボタンを「もう一度 A4 印刷する」として同じ `id` / `code` / `printNo` / 問題構成のまま重複履歴を作らず再印刷できる。さらに「プリント作成」タブ内の「過去の印刷プリント（閲覧・再印刷・取消）」・「採点する」タブの「最近の印刷プリント」・「アルバム・成績」タブの記録詳細モーダルから、**プリント閲覧モーダル**を開いて過去のプリントを印刷ダイアログを開かずに閲覧できる（15 件を超える履歴も「すべて表示」で全件参照可能）。閲覧モーダルでは「A4 プリント（画面幅に合わせた全体表示／原寸拡大切替）」と「問題・こたえ一覧（こたえ表示／非表示切替）」を切り替えられ、そのまま「A4 再印刷する」「こたえ・書き順を見る」「採点する／採点記録を見る」へ進める。
      2. **印刷履歴の取り消し**：未採点のプリントは、印刷直後の案内バナーの「印刷を取り消す」または「最近の印刷プリント」の「取消」（2段階確認）から論理削除（`deleted: true`）できる。取り消すとプリント番号（`printNo`）と未採点重複回避の枠が即座に解放され、同じシートをもう一度印刷すれば復活・再記録される。
  - A4 プリントの上部タイトル横（`No.4` 枠バッジ）および下部フッター（`No.4　プリントID: A7K3`）に表示し、さらに「最近の印刷プリント」「採点画面」「がんばりアルバム・詳細モーダル」にも引き継いで表示する。
- **A4 縦書き印刷（`@media print`）**:
  - `@page { size: A4 portrait; margin: 10mm; }`
  - 画面のナビ・設定ボタン等を非表示にし、プリントシート本体のみを A4 縦 1 枚に収める。
  - 上部ヘッダー：タイトル・**プリント番号（`No.4`）**・日付欄・名前欄（既定で対象子どもの名前を印字）・点数欄・QRコード＋ID。フッターにも対象子ども名・プリント番号・プリント ID を表示し、紙面での取り違えと順番の迷いを防ぐ。
  - **学年不一致の予防バナー**：選択中の子どもの学年とフォームで選んだ学年が異なる場合、プリント作成画面に注意バナーを表示し、該当学年の子どもが設定にいれば「○○に切り替える」1 タップボタンを出す（意図的な復習印刷は妨げない）。
  - 問題エリア（かきとりテスト・10 問標準）：`writing-mode: vertical-rl` の **1 段 × 10 列**（右から左へ `(1)`〜`(10)`）。各問の解答欄は、文字数や送り仮名の長さがヒントにならないよう、全問共通の**仕切りなし縦長 1 枠**（幅 `14.5mm` × 高さ `46mm`、縦の中心点線ガイドのみ）とする。11 問以上時は 2 段に自動切替。
  - 下部「まちがえた字を 5 回れんしゅうしよう！」エリア（かきとりテスト）：**60 マス自由グリッド（12 列 × 5 行・十字リーダー入り、右端に薄い 1〜5 の行番号つき）**を配置する。
  - **なぞりモード（`mode === 'trace'`）**: 小 1 向けの練習用。2 段 × 5 列のゆったり構成で、各問の中に「お手本（薄い灰色文字のなぞりマス）」列と「自分で書く（白紙マス）」列を左右に並べる。
  - 印刷時の QR 読取（採点画面）：
    - ライブカメラ（`getUserMedia` + `playsinline`/`muted`、`facingMode: { ideal: 'environment' }`）：`BarcodeDetector` 対応端末（Pixel 10 Chrome 等）はネイティブ検出、非対応端末（**iPad Safari** 等）は同梱の `vendor/jsQR.js` でオフスクリーン Canvas から連続スキャンする（外部 CDN 不要・オフライン動作）。
    - 補助経路としてモーダル内に「写真から QR を読み取る」ボタン（ネイティブカメラ撮影／写真選択 → 全域およびプリント右上クロップで `jsQR` 解析）、4 桁プリント ID 手入力、最近の印刷履歴 1 タップ選択を備える。
- **Acceptance**:
  1. `encodePrintPayload` → `parsePrintPayload` の往復で `code`, `childId`, `subject`, `grade`, `mode`, `problemIds`（および設定時は `printNo`）が完全一致し、`printNo` なしの旧 6 項目形式とも互換を保つ
  2. `qr.js` が 5〜20 問のペイロード（`printNo` 付き含む）に対して生成した QR マトリクスを、同梱 `jsQR` で実際にデコードして元のペイロードと完全一致する
  3. 印刷ボタン押下時にプリント履歴（`prints`）へ `printNo` 付きで自動記録される
  4. `nextPrintNumber()` は、未採番の既存プリントが 3 枚ある子ども×漢字では `4` を返し、印刷後は `5` に進み、別の子や新教科（算数など）は独立して `1`（またはその子・その教科の続き）から採番する
  5. `buildSheetFromPrint()` は保存済みプリント履歴から同一の `id`・`code`・`printNo`・問題順・QR ペイロードを持つ印刷シートを完全復元でき、再印刷しても重複履歴や番号進行を起こさない
  6. 未採点の印刷履歴を `deleted: true` で取り消すと、`activePrints()`・`pendingPrintProblemIds()`・`nextPrintNumber()` のいずれからも除外され、同じプリントを再印刷すると `mergeById()` により履歴へ正常に再登録される
  7. `printFromRecord()` は採点済みプリント記録から対応する印刷履歴（未保存時は記録の `results` から合成したプリント情報）を返し、かんたん記録では `null` を返す。プリント作成・採点・アルバムの 3 画面から印刷ダイアログを開かずにプリント閲覧モーダル（「A4 プリント」と「問題・こたえ一覧」）を表示できる

### 5. カメラ撮影・採点＆満点花丸合成＆圧縮保存（`app.js`, `sync.js`）

- **satisfies**: R-7, R-8, R-9, R-12, R-23
- **前提**: 1 問ごとの丸付け・直し指導は紙に赤ペンで行い、アプリ上でのデジタル赤丸・チェック・バツスタンプ機能は持たない（直し・5 回練習の完了後に撮影する運用にも対応）。
- **フロー**:
  1. プリントを呼び出す（最近の印刷履歴 1 タップ／プリント ID 入力／QR スキャン）。
  2. 上部で **対象の子ども** と **学習日** を確認・変更できる（初期値は QR／印刷履歴の子ども。プリント学年と選択中の子ども学年が違う場合は注意表示を出す）。
  3. 解答リストを初期全問「〇」で表示（各問題に正解漢字と親向け採点ポイント `tip` を表示）。紙で丸付けした結果をもとに、間違えた問題だけタップして「✕」にする。
  4. 「こたえ・書き順を見る（子ども用）」ボタンから、スマホ／iPad をそのまま子どもに渡して間違えた問題の解答・筆順を確認できる（→ §11）。
  5. 任意でプリント写真を撮影／選択し、HTML5 Canvas（長辺 1280px 基準・90°回転／拡大表示／やり直し対応）に表示する。
  6. **満点花丸・点数合成**：
     - **100 点（満点）のときだけ**、写真右上に二重花びらの大きな赤花丸＋`100点`＋`まんてん！`を自動合成する。
     - **100 点未満のとき**は花丸は描かず、赤ペンのすっきりした点数表示（例：`90点`）のみを合成する（紙に直接点数を書いている場合は合成 OFF 切替も可能）。
  7. **重複保存の防止**：同じプリント ID（`printCode`）の有効な採点記録がすでにある場合、保存時に「前の記録を上書き（置き換え）」（既定）か「別の記録として追加」かを選べる確認を表示する。上書き時は旧レコードを論理削除し、進捗を再構築する。
  8. 画像は JPEG（長辺最大 1280px・品質 0.72）に圧縮して `drill/images/<年>/<recordId>.jpg` に保存し、同時に `records`・`progress`・`prints` を更新・同期する。写真なしの場合は画像保存をスキップし、後からアルバムで写真追加も可能。
- **Acceptance**:
  1. 10 問中 9 問正解 → `score: 90, correct: 9, total: 10`（花丸は合成せず点数のみ）
  2. 10 問全問正解 → `score: 100` で満点花丸が合成される
  3. 採点画面で子どもを別の子に変更して保存すると、変更後の子どもの `records`・`progress`・`prints` に保存される
  4. 同じプリント ID を再保存して「上書き」を選ぶと、重複レコードが残らず 1 件に置き換わり、復習進捗も重複加算されない
  5. 写真なし採点でも記録・進捗が保存され、自動出題に即時反映される

### 6. がんばりアルバム・成績グラフ・記録の後から修正＆進捗再構築（`app.js`, `core.js`）

- **satisfies**: R-11, R-24
- **仕様**:
  - 子ども切替タブ＋教科・学年フィルタ。
  - 定着度ゲージ：全問題に対する「定着済み（緑）／復習中（黄）／未出題（灰）」の割合と件数。
  - 成績推移グラフ：直近の採点履歴（日付 × 点数）を Canvas に折れ線グラフ描画（外部ライブラリ不使用）。
  - がんばりアルバム：採点済みプリントを新しい順のカード一覧で表示（日付・点数・コメント・サムネイル）。タップで拡大モーダル表示（未キャッシュ画像は `Routine-data` からオンデマンド取得）。
  - **記録の後から修正（アルバム詳細モーダル）**：
    - **子ども変更（移動）**：間違えた子どもで保存してしまった記録を別の子へ移せる。
    - **日付・コメント・（かんたん記録時は教科・枚数・点数）の編集**。
    - **写真の追加／差し替え**：写真なしで先に保存した記録や、直し・5 回練習後に撮り直した写真へ差し替え可能（100点時は花丸自動合成）。
    - **削除**：2 段階確認で論理削除。
  - **復習進捗の自動再構築（`core.js`: `rebuildProgress`）**：
    - 記録の削除・子ども変更・上書きを行った際、影響を受けた子ども（変更前と変更後）の全有効記録（`!r.deleted` かつ `results` あり）を `date`＋`savedAt` 昇順で `applyGrading` リプレイし、`progress-<childId>.json` を再計算する。
    - 以前進捗が存在していた問題 ID が有効記録から消えた場合は `{ status: "unseen", streak: 0, wrongCount: 0, lastDate: "", nextReviewDate: "", updatedAt: nowIso }` を書き、他端末キャッシュとのマージでも確実にリセットされるようにする。
    - 変更前・変更後の学習日に対してお小遣いの過去週再判定（`rejudgeFrom`）も実行する。
- **Acceptance**:
  1. `rebuildProgress` は、ある子どもの有効記録 2 件をリプレイした結果が順次 `applyGrading` した結果と一致する
  2. 誤って長男に保存した記録を次男へ移動または削除すると、長男側の該当問題進捗が `unseen` に戻り、次男側に 1 回分の進捗が正しく再構築される
  3. 記録削除・子ども移動時に `Routine` 集計およびお小遣い集計へ即座に反映される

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

### 8. `Routine`（習慣きろく）との自動集計・お小遣い参照連携（`Routine` v1.5〜v1.6 側）

- **satisfies**: R-13
- **仕様**:
  - `GHStore.Layout` に `drillSettings`（`drill/settings.json`）、`drillYear`（`drill/records-<年>.json`）、`drillAllowance`（`drill/allowance.json`）、`pianoAllowance`（`piano/allowance.json`）を定義する。`drill/images/` 等は `Routine` の `kindOf()` 対象外として無視する。
  - `Routine` の項目タイプ `drill`（`ドリル（自動）`、`goalCount`: 1 日の目標枚数、既定 1、`subject`: 任意フィルタ）は、対象日の採点・かんたん記録から枚数（`sheets || 1` 合算）・実施科目一覧・最高点を自動集計し、値表示に科目名を含める（例：`1枚（漢字・90点）`、`2枚（漢字・算数）`）。
  - `Routine` は `piano/allowance.json` と `drill/allowance.json` を読み取り専用で参照し、対象の子どもの日画面にピアノ＋ドリルの合算残金・連続達成週数を表示する。
- **Acceptance**:
  1. `HomeDrill` が `drill/records-2026.json` に書いた記録（採点プリント／かんたん記録）を `Routine` の `sync.pull()` が読み込み、該当する子どもの `drill` 項目を自動で `done`・科目つき表示にする
  2. `Routine` は `drill/images/...` を読み込まない
  3. 既存の `piano`・`time`・`choice` の動作とテストが一切壊れない

### 9. かんたん記録（印刷なし・科目登録）（`core.js`, `app.js`, `sync.js`）

- **satisfies**: R-13, R-14
- **仕様**:
  - 「採点する」タブに「かんたん記録（印刷なし・市販ドリル等）」フォームを備え、子ども・学習日（既定今日）・教科（既定 `kanji`＝漢字、他教科も選択可）・枚数（1〜10、既定 1）・任意点数・任意ひとことを 1 画面で保存できる。
  - 保存先は通常の採点記録と同じ `drill/records-<年>.json`（`mode: "quick"`, `sheets`, `score: null | number`）。進捗マップ（漢字復習スケジュール）は変更しないが、アルバム・週集計・お小遣い・`Routine` 自動集計のすべてに即時反映される。
- **Acceptance**:
  1. かんたん記録で `subject: "kanji", sheets: 2` を保存すると、対象日の枚数が 2 枚・科目に `漢字` が含まれる
  2. 既存プリント採点（`sheets` 未指定）は 1 枚として集計される

### 10. お小遣い（週目標達成で連続増額・子ども別設定）（`core.js`, `calendar.js`, `sync.js`, `app.js`）

- **satisfies**: R-11, R-13
- **仕様**:
  - `piano-log` v3.1〜v3.5 と同一方式の週次お小遣いを `drill/allowance.json` で管理する。
  - **目標枚数（子ども別）**：子どもごとに平日目標 `goalW`・休日（土日祝、`calendar.js`）目標 `goalH` を設定（既定 各 1 枚）。体調不良日（`drill/settings.json` の `sick`、および `usePianoSick: true` 時は `piano/settings.json` の `sick` も合算）は目標 0 枚。
  - **週判定（月〜日）**：`since` 以降の日の目標合計 `goalAll` に対し、その週の枚数合計 `done >= goalAll`（`goalAll === 0` の場合は `done > 0`）で達成。週全体が体調不良で目標 0 かつ 0 枚の場合は `rest`（0 円だが連続達成週数 `n` を維持）。
  - **連続増額と子ども別金額**：達成すると `n = prevN + 1`、金額テーブル（子ども別 `rules.kidYen[childId]` が設定されていればそれ、なければ共通 `rules.yen`、既定 `[100, 200, 300, 400, 500]`）の `n` 週目（上限超えは末尾）を獲得。未達なら `0 円`・`n = 0`。
  - **自動確定と修正**：クラウド同期成功後、終了した過去週を自動確定（`settle`）。確定済み週の記録追加・削除や体調不良日変更時はその週以降を再判定（`rejudge`）。
  - **画面と大人ロック**：アルバム・成績タブに「お小遣い」パネル（残金・連続達成週数・今週の進捗・履歴）を表示。パスワード `123`（`config.js` の `allowance.parentPass`）の大人画面で「渡した（支払い登録・取消）」「ルール編集（対象子ども・開始週・共通金額・子ども別金額・ピアノ体調不良連動・ドリル体調不良日）」「最初から計算し直す」を行える。
- **Acceptance**:
  1. 月〜日の週目標（例：平日1枚・休日1枚＝計7枚）を達成すると 1 週目 100 円、2 週連続で 200 円、未達で 0 円・連続リセットになる
  2. 子ども別の目標枚数（例：長男 平日1/休日2、次男 平日1/休日1）と子ども別の金額テーブル（`kidYen`）がそれぞれ独立に計算される
  3. 体調不良日（`drill.sick` または `usePianoSick: true` 時の `piano.sick`）はその日の目標が 0 になり、全休週は `rest` として連続週数が維持される
  4. 支払い（`pay`）・取消（`unpay`）・確定（`settle`）・再判定（`rejudge`）・再計算（`recalc`）が操作キュー（`applyAllowOps`）経由で安全にマージされる

### 11. 子ども向け「こたえ・書き順」ビュー（`app.js`, `vendor/kanji-strokes.js`）

- **satisfies**: R-6, R-8, R-24
- **目的**: 子どもが間違えた問題の直し・5 回練習をするときに、親のスマホ／iPad をそのまま渡して正しい答えと漢字の書き順（筆順）を確認できるようにする。
- **起動箇所**:
  - 採点画面（「こたえ・書き順を見る（子ども用）」ボタン）
  - アルバム詳細モーダル（「こたえ・書き順を見る（子ども用）」ボタン、および間違えた問題の各行タップ）
- **仕様**:
  - 初期表示は **「まちがえた問題だけ」**（全問正解時は「ぜんぶの問題」）。上部の切替ボタンで「まちがえた問題（N問）」「ぜんぶの問題（M問）」を切り替えられる。
  - 子どもが誤って記録を消したり設定を変えたりしないよう、専用モーダルで大きく見やすく表示し、「まえへ／つぎへ」や問題番号チップで移動できる。
  - 問題の「正解」（例：`短い`・`漢字`）を 1 文字ずつボタン表示し、選択中の文字について **書き順 SVG ボード** を表示する（初期選択は対象漢字 `p.kanji` または最初の漢字）。
  - **書き順 SVG ボード（`vendor/kanji-strokes.js`・KanjiVG 由来・完全オフライン）**:
    - 十字リーダー入りのお手本マス（viewBox `0 0 109 109`）上に、全体の薄い下絵・**書き終えた画（濃紺／黒）**・**今の画（赤の強調＋書き始め位置の赤い点）**・**各画の画順番号（1, 2, 3…）** を表示。
    - 操作ボタン：**「▶ 書き順を再生」**（1 画ずつ順にアニメーション描画）・**「← 1画もどる」**・**「1画すすむ →」**・**「ぜんぶ表示」**。
    - 画数表示（例：`全 13 画`／`いま 3 画目`）と、親向け採点ポイント（`tip`、例：`とめ・はねに注意`）を併記する。
    - 辞書に未収録のカスタム文字の場合は大きなお手本文字＋ポイントを表示して安全にフォールバックする。
- **Acceptance**:
  1. 内蔵小1・小3漢字データ（280問）の解答に含まれる全 327 文字（漢字 299 字＋送り仮名仮名 28 字）が `vendor/kanji-strokes.js` に収録され、すべての文字で `p.length >= 1` かつ `n.length === p.length * 2` を満たす
  2. 間違えた問題があるとき、子ども向けビューは既定で間違えた問題のみを抽出し、全問表示にも切り替えられる
  3. 採点画面・アルバム詳細モーダルの両方から子ども向け「こたえ・書き順」ビューを開き、書き順アニメーション・1 画ステップ操作ができる
