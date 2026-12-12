## 旧形式 block_state・混在リストの summon を BDS で照合（#804）

Java 26.3 の記録と、変換後のランタイム（BDS 1.26.66.1）の `summon block_display` と storage への読み戻しを照合した。[旧形式のシナリオ](../../../scenarios/convert/display-summon-legacy.json) と[混在リストのシナリオ](../../../scenarios/convert/display-summon-mixed-lists.json) を `bedrockRuntime: "actions"` で実行し、必須観測 `scores.ok`・`storage.probe:display` が `knownDiffs` なしで3回続けて完全一致した（2026-12-13）。

- 召喚の成否（`execute store result`）は8件とも Java と同じ1だった。
- 26.3 が `Name` を読まずに `minecraft:air` とすること、`id` を採ること、解読できない変形を全体の既定値にすること、混在リストと16要素の行列を float の変形にすることも同じ結果だった。

1.20.6〜26.2 の記録は BDS では照合していない。正規化との突き合わせは `packages/bridge/src/runtime-display.data.test.ts` で行う（[#782 の実測](782-display-summon-legacy-formats.md)）。クライアント描画は観測に含まない。

```sh
JE2BE_SCENARIO_IDS='["convert/display-summon-legacy","convert/display-summon-mixed-lists"]' npx vitest run --config vitest.servers.config.ts packages/bridge/src/scenario/scenarios.servers.test.ts
```
