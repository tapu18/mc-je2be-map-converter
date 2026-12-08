## Java と BE で ID が違う種類の再配置（#636）

Java 26.3 → Chunker 1.21.0 → BDS（`tools/servers.json` の固定版）。根拠は
[`placed-entity-types.servers.test.ts`](../../../packages/bridge/src/placed-entity-types.servers.test.ts)。

Java で `zombified_piglin`・`evoker`・`tropical_fish`・`illusioner` と `falling_block`（`NoGravity:1b`）を保存し、変換した。

| 変換の対応表 | 初期化のログ | BE で観測した個体 |
| --- | --- | --- |
| 修正前（Java の ID をそのまま `spawnEntity` に渡す） | `5 entity placements, 5 entity errors` | なし（5 体とも生成に失敗した） |
| 修正後（`bedrockEntityType`・`UNSUMMONABLE` を使う） | `3 entity placements, 0 entity errors` | `evocation_illager`・`zombie_pigman`・`tropicalfish`。`evoker` の 5、`zombified_piglin` の 3 の UUID スコアも移った |

修正後は `falling_block` を「BE で召喚できない種類」、`illusioner` を「BE に対応する種類がない」としてレポートに出し、再配置しない。
修正前の結果は、`placed-entities.ts` の種類変換を一時的に旧来の素通しに戻し、同じテストのレポートの検査を外して実行した（2026-12-08）。
修正後のテストは連続 3 回通った。
