# M2 の検証用マップ3本の締めの照合（#104）

Java 26.3 と BDS 1.26.66.1 で、`datapack/gimmick-door`・`datapack/gimmick-quest`・`convert/gimmick-vault` を `packages/bridge/src/scenario/scenarios.servers.test.ts` で照合した（2026-12-13、コミット 70ed81e、再試行なしで3回連続成功）。

| シナリオ | BE の結果 | 変換レポートの事前警告 |
| --- | --- | --- |
| `gimmick-door` | 全項目が一致（既知差分なし） | `bossbar` の2行（`native rewrite unsupported`）。行は失敗し、後続の行と tick は Java と一致 |
| `gimmick-quest` | 全項目が一致（既知差分なし） | なし |
| `gimmick-vault` | スコア 12 件中 11 件が一致。`lamp` の `#code` だけが既知差分 | 比較器（5,-58,5）の `runtime_success_read`（既知差分の原因）と、`runtime_native_state`（結果は一致） |

- 事前警告のない既知差分は残っていない。手修正は使っていない
- `gimmick-vault` は CLI で `.mcworld` にしてボタンで押す `packages/bridge/src/playtest.servers.test.ts` も通った（同日、1回）
- `gimmick-door` の `advancement revoke @a only …` は、ランタイムが進捗を扱うようになった（#412）ため、変換レポートの警告も BDS の `fails without a BE command` の警告も出なくなっていた。「委譲先のない行の後も続く」を確かめるため `bossbar set m2:door/none visible false` に替えた。Java の正解データは変わらない。BDS の警告は `load` の7行目と `tick` の4行目に1回ずつ出た（手動の確認）

再現：上の3 ID を `JE2BE_SCENARIO_IDS` の JSON 配列で指定し、`npm run test:servers -- --retry=0 packages/bridge/src/scenario/scenarios.servers.test.ts` を3回実行する。
