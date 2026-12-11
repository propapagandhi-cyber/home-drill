---
title: Glossary
status: confirmed
updated: 2026-12-12
owner: Ken
---

# 用語集

| 用語 | 定義 |
|---|---|
| 子ども（Child） | プリントを解く対象者。`drill/settings.json` に `id`, `name`, `grade`, `color`, `routineId` で定義する |
| 問題（Problem） | 1 問のデータ。`id`, `subject`, `grade`, `unit`, `kanji`, `reading`, `prompt`, `answer`, `tip` を持つ |
| 進捗（Progress） | 子ども × 問題ごとの定着状態。`status`（`unseen` 未出題／`review` 復習中／`mastered` 定着済み）、`streak`（連続正解数）、`wrongCount`（累計誤答数）、`lastDate`、`nextReviewDate` を持つ |
| プリント（Print） | 1 回の印刷で生成された問題セット。固有の `id` と短い英数字の `code`（例: `A7K3`）、QR ペイロード（`HD1:…`）を持つ |
| 採点記録（Record） | 採点確定した 1 枚のプリント結果。日付・子ども・教科・学年・点数・正答数・問題数・問題別正誤・コメント・保存画像パスを持つ |
| なぞりモード（Trace Mode） | 主に小 1 向けの印刷モード。薄い灰色のお手本マスと、自力で書く練習マスを並べて印刷する |
| 十字リーダー | 漢字練習マスの中心に引く縦横の点線ガイド |
| 花丸（はなまる） | 採点確定時にプリント画像右上へ自動合成する手書き風の赤い花丸。100 点時は二重花びらの豪華版を描く |
| 接続コード | `KIROKU1:` で始まる接続文字列。`Routine`・`piano-log`・`HomeDrill` で共通の `Routine-data` リポジトリへつなぐ |
| データ用リポジトリ | 非公開の GitHub リポジトリ（`Routine-data`）。`HomeDrill` は `drill/` 配下だけを読み書きする |
