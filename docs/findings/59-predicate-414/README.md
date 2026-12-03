# predicate の主要条件（#414）

検証: Java 26.3 / BDS 1.26.66.1 と、旧形式の Java 1.21.4。

## 根拠

- `scenarios/datapack/predicates.json` と `.java.json`：7条件の組み合わせ、execute if/unless、末尾条件の結果、predicate= と !predicate= をスコアで観測する。`requiredObservations: ["scores.r"]`。既知差分なし。
- `scenarios/convert/predicate-chains.json` と `.java.json`：関数内の setblock → 参照先の location_check → スコア、削除後の unless、同じチェーンの setblock → predicate を比較する。3つのスコアは各1、チェーンの振り分けは runtime。
- `packages/bridge/src/predicates.data.test.ts`：同じ主要条件シナリオを Node の中核でも Java 正解データと比較する。
- `packages/bridge/src/scenario/predicates-legacy.servers.test.ts`：同じ条件木を condition・明示的 reference・配列の旧形式にして Java 1.21.4 で実行し、26.3 の記録と比較する。

## 観測

execute の条件は実行コンテキストの原点を使う。一方、セレクタの predicate= の距離と location_check は候補自身の位置を原点にする。離れた位置（30 -59 30）から選択しても distance.absolute=0 は各候補に一致した。predicate のフィルタ後に sort/limit を適用する中核の経路は Node テストでも検証する。

entity_properties は牛だけの種類照合、距離（各軸・水平・絶対距離）、entity の位置、5フラグが false の照合、NBT Tags の部分集合を比較した。location_check は座標範囲、dimension、Y/X offset、stone と oak_log[axis=x] を比較した。乱数条件は chance=0/1 を比較した。all_of・any_of の空配列、inverted、入れ子の参照も含む。

Java 26.3 は condition キーの従来 JSON を `No key type` で拒否した。type にした entity_properties の predicate 内に従来の type キーを置くと `Unknown registry key ... minecraft:type` で拒否した。26.3 の type、minecraft:entity_type 等のキーと文字列参照、1.21.4 の旧形式をそれぞれ実サーバーで読み込み、上の正解データと一致した。

ブロック書き込み後に predicate の参照先で読む場合も、チェーン全体を同期委譲できる段階で実行すると Java と一致した。

## 検証範囲の限界

フラグの各 true 状態、接地フラグ、OnGround/Item の NBT、0/1以外の確率分布はこのシナリオの実測対象ではない。装備・効果・biome・light・fluid・構造物やタグ ID、動的な数値プロバイダーは未対応としてレポートする。

## 反復検証

2026-12-03、新規の実機テスト全5件を3回連続実行し、各回とも5件成功した。両BDSシナリオの比較結果は各回 `completeMatch: true`、必須項目の差分・不足・比較不能は0、knownDiffsは0。

```sh
JE2BE_SCENARIO_IDS='["datapack/predicates","convert/predicate-chains"]' npx vitest run --config vitest.servers.config.ts packages/bridge/src/scenario/scenarios.servers.test.ts packages/bridge/src/scenario/predicates-legacy.servers.test.ts
```
