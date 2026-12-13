# scoreboard.dat の保存済み目的変数の未対応の判定基準と描画の種類（#855）

2026-12-14 に `sample-map/` のうち `scoreboard.dat` を持つ 17 ワールドを `JavaWorld.scoreboard()` で読み、`unsupportedObjectives`（`packages/converter/src/convert.ts`）で調べた。目的変数 411 個のうち、未対応の `CriteriaName` は 5 作品・11 個、`integer` 以外の `RenderType` は 1 個だった。ほかの 12 ワールドは 0 個。

| 作品 | 目的変数 | 未対応の `CriteriaName` | `RenderType` |
| --- | --- | --- | --- |
| Lock_in_pumpkin | 8 | `minecraft.used:minecraft.egg` | — |
| エンドレス・コア | 25 | `health` | `hearts`（同じ目的変数） |
| 秘海館 | 4 | `minecraft.custom:minecraft.damage_taken` | — |
| 深海からの脱出 | 10 | `minecraft.custom:minecraft.` の `walk_one_cm`・`jump`・`sprint_one_cm`、`minecraft.mined:minecraft.` の `red_concrete_powder`・`black_concrete_powder`・`blue_concrete_powder` | — |
| 勇者と魔王 | 40 | `minecraft.used:minecraft.oak_sign`、`minecraft.custom:minecraft.damage_taken` | — |

- Java 26.3 で `scoreboard objectives add hp health` を実行して保存すると、`RenderType` は指定しなくても `hearts` になる。`deathCount`・`trigger`・`dummy` と `minecraft.custom:minecraft.walk_one_cm` では `integer` 以外の値は保存されない。根拠は [変換レポートの実サーバーテスト](../../../packages/bridge/src/convert-report.servers.test.ts)。
