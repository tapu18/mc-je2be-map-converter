# `datapack/predicates` の揺れが止まったことの確認（#915）

`probe:flags` の `is_baby: false` の比較が、BE で約1割の頻度で失敗していた（BDS 1.26.66.1、`if_flags`・`sel_flags` が java=2・bedrock=1）。#1029 で NBT 付きの `summon` を必ず成体で出すようにした後の main（`b7512c1`）で、BDS 1.26.70.3 の比較を再試行なしで20回続けて実行し、20回とも `completeMatch: true`・既知の差分なしで成功した（2026-12-21）。シナリオと正解データは変えていない。

変更前の失敗率を1割とすると、直っていなくても20回続けて成功する確率は約12%ある。回数だけでなく、成体で出すことを直接確かめた [#1029 の記録](../37-名前-タグ-火-接地とフラグの仮想-NBT-381/1029-summoned-babies.md) と合わせて根拠とする。種類ごとの幼体の割合（Java・BE）もそちらにある。

再現（20回繰り返す）：

```sh
JE2BE_SCENARIO_IDS='["datapack/predicates"]' npx vitest run --config vitest.servers.config.ts --retry=0 packages/bridge/src/scenario/scenarios.servers.test.ts -t bedrock
```
