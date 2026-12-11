---
adr: 0002
title: データと採点済み画像は Routine-data に置き、Routine と共有する
status: accepted
scope: data
supersedes:
superseded_by:
date: 2026-12-12
---

## Context（背景・前提）

- 初期のたたき台では GAS + Google スプレッドシート + Google ドライブを想定していた。
- 一方、Personal 全体の標準（`Personal/CLAUDE.md`、2026-12-12 確定）および `Routine`（ADR-0003）では、家族向け Web アプリは「公開リポジトリ（GitHub Pages）＋非公開データリポジトリ（`Routine-data`）＋接続コード（`KIROKU1:…`）＋ `ghstore.js`」で統一する方針となっている。
- Ken から「`Sheet-Music`（`piano-log`）同様、`Routine` で管理し、自動集計まで連携する」「v1 からカメラ撮影＋赤丸・花丸スタンプの圧縮 JPEG（100〜150KB）も `Routine-data` に保存する」との方針が確定した。

## Decision（決めたこと）

1. 保存先は `Routine-data` の `drill/` 配下に置く（`settings.json`, `records-<年>.json`, `prints-<年>.json`, `progress-<childId>.json`, `custom-problems.json`, `images/<年>/<recordId>.jpg`）。
2. `ghstore.js` は `Routine`・`piano-log`・`HomeDrill` で同一内容とし、`writeBase64()` と `blobBase64()` を追加してバイナリ JPEG の安全な読み書きに対応する。
3. `Routine` 側の `sync.pull()` は `drill/settings.json` と `drill/records-<年>.json` のみを読み、`drill/images/` 等は対象外とすることで習慣きろくの起動速度への影響を防ぐ。
4. `HomeDrill` 側も初回同期では画像を一括取得せず、がんばりアルバムで表示するときにオンデマンドで取得してメモリキャッシュする。

## Consequences（結果・トレードオフ）

- 既存の接続コード（`KIROKU1:…`）をそのまま貼り付けるだけで全端末が即座につながり、GAS デプロイや Google ログインが不要。
- `Routine` 側でピアノ練習とまったく同じ体験で「毎日のドリル達成」を自動集計できる。
- 2 人が毎日 1 枚（約 120KB）撮影保存すると年間約 90〜110MB 増える。数年後にリポジトリが重くなった場合は、古い画像の削除・アーカイブ機能をフェーズ 2 で検討する。

## Alternatives（検討した他案）

- **GAS + Google スプレッドシート + Google ドライブ**: デプロイ・権限設定の手間が増え、`Routine` との二重管理になるため不採用。
- **画像だけ別リポジトリに分ける**: 接続コードが 2 本になり運用が煩雑になるため、v1 では `Routine-data` に統合する案を選択した。
