# おうちドリル（HomeDrill）

小学生向けの家庭学習プリント作成・赤丸スタンプ採点・復習管理 Web アプリ。
A4 プリントを印刷して紙に鉛筆で解き、親がアプリ上で採点（赤丸・花丸スタンプ＋圧縮画像保存）すると、間違えた問題を自動で優先復習します。

記録は `Routine`（習慣きろく）および `piano-log` と同じ **非公開データリポジトリ（`Routine-data`）** に JSON＋JPEG で保存し、習慣きろく側で毎日の学習達成を自動集計できます。

## 知りたいこと → 読むファイル

| 知りたいこと | 読むファイル |
|---|---|
| 作業ルール・技術スタック・コマンド | [CLAUDE.md](CLAUDE.md) / [GEMINI.md](GEMINI.md) |
| いまどこ・次に何を・未確定事項 | [STATUS.md](STATUS.md) |
| なぜ作るか・要件（R-n）・品質特性 | [spec/requirements.md](spec/requirements.md) |
| 用語集 | [spec/glossary.md](spec/glossary.md) |
| 仕様本体（アーキテクチャ・データ・振る舞い＋受入） | [spec/software.md](spec/software.md) |
| 設計判断の理由（ADR） | [spec/decisions/README.md](spec/decisions/README.md) |
| 公開・初期設定の手順書（親向け） | [docs/setup.md](docs/setup.md) |

## ローカル起動・テスト

```bash
# 単体テスト（ネットワーク不要）
node --test "impl/tests/*.test.js"

# ローカル開発サーバー（偽の GitHub API つき）
node impl/tests/mock-server.js --demo
# → http://localhost:8765/
```
