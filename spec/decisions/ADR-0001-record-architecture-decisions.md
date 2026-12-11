---
adr: 0001
title: 設計判断を ADR で記録する
status: accepted
scope: process
supersedes:
superseded_by:
date: 2026-12-12
---

## Context（背景・前提）

本プロジェクトは Claude Code と Antigravity（Gemini）が交代で保守し、Ken が自然言語で指示して運用する。重要な設計判断の背景が会話履歴だけに消えないようにする必要がある。

## Decision（決めたこと）

`C:\ai\.project-doc-structure\project-doc-structure.md` に従い、アーキテクチャ・データ・運用上の重要判断を `spec/decisions/ADR-NNNN-slug.md` に追記イミュータブルで記録する。

## Consequences（結果・トレードオフ）

- AI 交代時や将来の機能追加時に「なぜ GAS ではなく GitHub にしたか」等の前提を迷わず参照できる。

## Alternatives（検討した他案）

- README やコードコメントだけに書く（後から検索・追跡しづらいため不採用）。
