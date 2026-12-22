# #675 ランタイムのエンティティ属性を使うときだけ読む（BDS 実測）

計測日は2026-12-05。環境は #663（[663-entity-tick-cost.md](663-entity-tick-cost.md)）と同じ（Intel Core i5-11400、WSL2、BDS 1.26.66.1、安定版 Script API 2.11.0、JE 文法26.3、Node v24.13.1、#573 適用前の確定処理）。各ラベルは独立した BDS プロセス3回で、警告・watchdog は0件。

| ラベル | コード | 結果 |
| --- | --- | --- |
| 改善前 | main `fa6c386` | [results-entity-675-before.json](../../../poc/function-tick-cost/results-entity-675-before.json)、[results-675-before.json](../../../poc/function-tick-cost/results-675-before.json) |
| 試作（属性ごとのクロージャを持つオブジェクト） | `7f219f4` | [results-entity-675-closure.json](../../../poc/function-tick-cost/results-entity-675-closure.json)、[results-675-closure.json](../../../poc/function-tick-cost/results-675-closure.json) |
| 改善後（prototype の getter を持つクラス） | `76f9bda` | [results-entity-675-after.json](../../../poc/function-tick-cost/results-entity-675-after.json)、[results-675-after.json](../../../poc/function-tick-cost/results-675-after.json) |

再現は `node poc/function-tick-cost/record-entity.ts <ラベル> 3` と `node poc/function-tick-cost/record.ts <ラベル> 3`。計時の境界は [計測手順](../../../poc/function-tick-cost/README.md)。

## 変更

`runtimeEntity`（`packages/runtime-host/src/host.ts`）は候補ごとに `getAABB`・`getHeadLocation`・`location`・`getRotation`・`getTags` などをすべて先に読んでいた。改善後は `LazyEntity` が各属性を初めて使われたときに BE から読み、そのオブジェクトの中で保持する。`entityById` はすでに読んだ `location` と ID を渡す。実行者の参照（predicate の `entity`、`trigger`）は `entityById` 経由にした。

## 読む時点

- Java は execute の修飾句（`as`・`at`・`positioned as`・`if entity`）を全実行者に適用して分岐を作ってから、各分岐の `run` を実行する。先の `run` がエンティティを動かしたりタグを付けたりしても、後の分岐の位置と条件は変わらない。シナリオ `datapack/execute-fork-entity-reads`（[記録](../../../scenarios/datapack/execute-fork-entity-reads.java.json)）：2体を `execute as @e[tag=fork] at @s run tp @e[tag=fork] ~ ~1 ~` で動かすと y は −60 → −59（後の分岐も動く前の位置から +1）、`positioned as @s` でも −59 → −58、`if entity @e[tag=cond,tag=!seen]` と `if entity @s[tag=!marked]` は先の run がタグを付けた後も2分岐とも実行された（`#cond_runs 2`、`#self_runs 2`）。BE のランタイム（改善後）も一致した。
- 中核はセレクタが返したエンティティを、その選択・修飾句の中だけで使う（execute の分岐の `yield` は予算の計数で、処理を中断しない。修飾句は全分岐を作ってから run に進む）。この間にコマンドは実行されないため、初めて使うときの読み取りは、選択時の読み取りと同じ状態を見る。この使い方を `RuntimeEntity` の契約として `execution-host.ts` に書いた。
- 同じ tick 内の生成・タグ変更・移動・削除、ロード外・別 dimension の扱いは `selector-executor.servers.test.ts` が改善後も通る（`entityById` と `entities()` の結果の全属性の一致を含む）。`context-executor.test.ts` に、`@e[tag=m]` の選択が候補のタグだけを読み、引数のない `@s` が属性を読まないことを足した。

## 費用の変化

API の単価（µs/回、`je2be:entity-api`）。範囲は3回×その体数の3条件（一致数違い）の最小〜最大。

| 呼出し | 体数 | 改善前 | 試作 | 改善後 |
| --- | ---: | ---: | ---: | ---: |
| 製品 `host.entityById()` | 50・200・800 | 18.1–22.2 | 12.6–15.2 | 8.9–11.6 |
| 製品 `selectEntities(@s)` | 50・200・800 | 23.7–28.4 | 17.1–20.8 | 13.6–16.9 |
| 製品 `host.entities()`（1回） | 50 | 640–830 | 315–390 | 97.5–105 |
| | 200 | 2530–3060 | 1250–1540 | 350–430 |
| | 800 | 11000–12700 | 5520–7840 | 1480–1960 |
| 製品 `selectEntities(@e[tag=m])`（1回） | 50 | 702–765 | 430–495 | 190–238 |
| | 200 | 2740–3100 | 1660–2150 | 690–860 |
| | 800 | 11500–13800 | 6960–9120 | 3040–4680 |
| `runCommand("setblock …")`、直前に製品 `host.entities()` | 50 | 35–110 | 47.5–112 | 22.5–50 |
| | 200 | 100–200 | 180–330 | 20–60 |
| | 800 | 400–680 | 760–1280 | 40–240 |
| `runCommand("setblock …")` 単独 | 50・200・800 | 20–80 | 20–80 | 22.5–80 |

- `@s` 1回（`selectEntities(@s)`）は約24 µsから約15 µsになった。`entityById` は約19 µsから約10 µsで、残りは `getEntity`・`isValid`・`dimension`・`isChunkLoaded`・`location` と、オブジェクトの生成。
- `host.entities()` の候補1体は約13〜15 µsから約2 µsになった。`@e[tag=m]` の選択の候補1体は、タグの読み取りを含めて約4〜6 µs。
- 列挙の直後の `runCommand` は、800体で 400–680 µs から 40–240 µs になり、単独の値（40–80 µs）に近づいた。
- **試作は改善が小さく、列挙後の `runCommand` が悪化した。** 属性ごとの getter を持つオブジェクトリテラルは、候補1体ごとに十数個のクロージャを作る。何も読まない `host.entities()` でも候補1体約7 µs かかり、列挙後の `runCommand` は800体で 760–1280 µs になった。getter をクラスの prototype に置くと、候補1体約2 µs で、`runCommand` の増加もほぼ消えた。クロージャの生成と、その解放（GC）が `runCommand` の中で起きているという説明は推定で、確かめていない。

tick の差分（`je2be:entity-tick`、全一致、選ばれた1体×1行または候補1体×1回あたり µs、3回の範囲）。

| 段 | 体数 | 改善前 | 改善後 |
| --- | ---: | ---: | ---: |
| `@e` の列挙（enum の selectEntities ÷ 10×体数） | 50 | 18.4–20 | 6.4–8 |
| | 200 | 15.2–16.2 | 4.3–5.2 |
| | 800 | 15.9–16.8 | 4.4–4.9 |
| `@s` 1回（score 変種の `@s` selectEntities ÷ 呼出し数） | 50 | 28.2–29.2 | 16.2–18 |
| | 200 | 27.2–29.8 | 16.6–18.4 |
| | 800 | 28.9–29.6 | 16.6–18.1 |
| native 変種の `runCommand` 1回 | 50 | 80–140 | 60–120 |
| | 200 | 200–360 | 240–340 |
| | 800 | 600–933 | 1130–1370 |

- 800体・全一致の score 変種（#583 の行×10）は 1517–1532 → 1246–1286 ms/tick。内訳は `@s` 462–474 → 266–290、`@e` 144–149 → 52–54 ms。中核残差（326–332 → 337–374）、スコア投影（308–315 → 297–313）、`readBlockCandidates`（240–260 → 252–265）は変わらない。
- 800体・1体一致の score 変種は 183–193 → 57.3–63 ms/tick。tick に占める `@e` の割合は 83〜87 % から 61〜63 %。
- native 変種の800体・全一致の `runCommand` は、改善後のほうが大きかった（600–933 → 1130–1370 µs）。800体・1体一致では 1330–1570 → 367–600 µs と小さくなった。全一致では1 tick に `@s` の参照が 16,000回あり、その分のオブジェクトの解放が `runCommand` の中に入っている可能性がある（推定、確かめていない）。

#583 の関数 tick 費用（`record.ts`、全行実行の tick 全体 ms、3回の平均の範囲）。

| 条件 | 改善前 | 改善後 |
| --- | ---: | ---: |
| 200行・50体 | 288–296 | 239–249 |
| 800行・50体 | 1162–1186 | 894–1015 |
| 50行・200体 | 345–357 | 279–308 |
| 200行・200体 | 1321–1386 | 1047–1264 |
| 800行・200体 | 5255–5406 | 4576–5058 |
| 0体（50・200・800行） | 5–7・10–11・33–34 | 5–7・10–11・34–35 |

- 200行・200体の `selectorMs`（`@e`・`@s` 全体）は 585–606 → 300–365 ms。#663 の推定（約400 ms の削減）より小さいのは、`@s` が約8 µs まで下がらず約15〜17 µs 残ったため。
