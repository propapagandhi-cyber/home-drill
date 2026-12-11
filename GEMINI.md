# GEMINI.md — Antigravity（Gemini）向け作業ルール（HomeDrill — おうちドリル）

このフォルダの正典ルールは [`CLAUDE.md`](CLAUDE.md)、Personal 全体の共通ルールは [`../CLAUDE.md`](../CLAUDE.md)。
**作業の前に必ず `CLAUDE.md` と `STATUS.md`、関係する `spec/` を読むこと。**

## 要点（まちがえやすい所）

- **Claude Code と同時作業しない。** 着手前に `git status` とブランチ（`vX.Y` が残っていないか）を確認する。
- **計画は `spec/software.md` に Acceptance 付きで先に書く。** 終わったら `STATUS.md` に「Antigravity が作業した」と記録し、確定値を `spec/` に書き戻す。
- **保存先は `Routine-data`（GitHub 非公開リポジトリ）**＋ `ghstore.js`＋接続コード（`KIROKU1:…`）。Google Sheets / Drive / GAS を使わない。
- **`ghstore.js` の正は `../Routine/impl/src/ghstore.js`。** 3 アプリ（`Routine`・`piano-log`・`HomeDrill`）で同じ内容に保つ。
- **公開リポジトリに家族の実名・記録・採点画像・トークン・接続コードを入れない。**
- **ブランチは `vX.Y`、worktree 不使用、push は Ken に言われたときだけ。** コミットメッセージは英語。
- **実機確認（Pixel 10・iPad・実プリンターでの A4 印刷）は Ken が行う。** 自分で確かめた範囲と未確認範囲を `STATUS.md` に分けて書く。
