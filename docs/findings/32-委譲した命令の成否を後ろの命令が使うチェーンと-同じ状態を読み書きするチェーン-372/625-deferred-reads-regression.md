# reads の共有状態引き連れ後の実機回帰確認（#625）

2026-12-04、Java 26.3 → Chunker 1.21.0 → BDS 1.26.66.1、製品パックの `@minecraft/server` 2.11.0。

## ブロック状態の検査チェーン

根拠: `packages/bridge/src/chunker-block-mappings.servers.test.ts`。

- ブロック条件を含む reads チェーンと同じ `probe checks` を使う検査チェーンを遅延側に引き連れると、`je2be:run` の起動時の `successCount` は 0 になった。初回 CI のログは [PR #661 の bridge-6](https://github.com/tapu18/mc-je2be-map-converter/actions/runs/47320037420/job/144997055650) にある。
- スコア目標 `checks` と `probe = 0` を Java 側の初期状態に置いて変換し、各検査の起動後に BDS のスコアを読んだ。ビートルート・キノコブロック・ハーフブロックに対する既存の if/unless 条件は、期待するスコア増分と最終合計を満たした。
- テストは起動直後の戻り値と、遅延実行後の累積スコアを別々に検証する。
- 更新後の実機テストは3回連続で成功した。

## 既存の関連テスト

`deferred-chain.servers.test.ts` と `chain-hazards.servers.test.ts`、`packages/bridge/src/representative-map/` 全10ファイルをまとめた実行は、12ファイル36テストが成功した。代表マップの成功は各テストに定義した比較条件の成功を示し、既知の未対応箇所を含む全チェックポイントの JE/BE 一致を示すものではない。
