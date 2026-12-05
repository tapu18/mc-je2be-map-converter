# #663 エンティティ多数の関数 tick に残る費用の分解（BDS 実測）

計測日は2026-12-05。CPU は Intel Core i5-11400（12論理CPU）、メモリ8,243,036,160 bytes、OS は Linux 5.15.167.4（WSL2）、BDS 1.26.66.1、安定版 Script API 2.11.0、JE 文法26.3、Node v24.13.1。#573 適用前の確定処理。計測したコードは `0c1124a`（#648 適用後の main `3772d01` に PoC だけを足したもの）。製品コードは変えていない。

- 3回分（独立した BDS プロセス、各回新しいワールド）は [results-entity-663.json](../../../poc/function-tick-cost/results-entity-663.json)。各回の環境、バンドルの SHA-256、全サンプル、各条件の開始時の負荷を含む。3回とも watchdog・slow/spike 警告と Scripting ERROR は0件。
- 手順と計時境界は [計測手順](../../../poc/function-tick-cost/README.md) の「#663」。`node poc/function-tick-cost/record-entity.ts 663 3` で再現する。

## 計測の形

エンティティ数（armor stand 50・200・800体、プレイヤー0人、すべてロード範囲内の overworld）と、`@e[tag=m]` に一致する数（全数・1/10・1体、生成順に均等に散らす）を独立に振った。

1. **API の単価**（`je2be:entity-api`）：BE API の呼出し1回と、製品のホスト・中核の1段（`host.entities()`、`host.entityById()`、`selectEntities`、`readBlockCandidates`、`projectHolder`、`readScores`、`syncScores`）を、1 tick に1種類ずつ繰り返して測った。1体ずつの測定は1条件で約20,000回、1呼出しの測定は最低20回。
2. **段ごとの差分**（`je2be:entity-tick`）：同じ行を10行並べた関数を製品の `runTick` → `commitState` で実行し、段を1つずつ足した変種の差で、選ばれた1体ごとの費用を求めた。分岐上限は計測内だけ200,000（800体の全一致が既定10,000を超えるため）。50・200体はウォームアップ1＋5 tick、800体は1＋3 tick。

| 変種 | 1行 |
| --- | --- |
| enum | `execute if entity @e[tag=m]` |
| as | `execute as @e[tag=m] run scoreboard players add #c bench 1` |
| at | `execute as @e[tag=m] at @s run scoreboard players add #c bench 1` |
| block | `execute as @e[tag=m] at @s if block ~ ~-1 ~ minecraft:stone run scoreboard players add #c bench 1` |
| self | `execute as @e[tag=m] run scoreboard players add @s bench 1` |
| score | `execute as @e[tag=m] at @s if block ~ ~-1 ~ minecraft:stone run scoreboard players add @s bench 1`（#583 の行） |
| native | score の行と委譲する `setblock` を交互に10行ずつ |

各 tick の `@e` の呼出し10回、`@s` の呼出し数（at・block・self は一致数×10、score・native は×20）、`runCommand` 10回（native のみ）と、最後に `#c`・各エンティティのスコア（ランタイムと BE の両方）・エンティティ数を検証した。

## 1回あたりの費用

API の単価（µs/回）。範囲は3回×その体数の3条件（一致数違い）の最小〜最大。1体あたりの属性は体数・一致数によらずほぼ一定だった。

| 呼出し | 50体 | 200体 | 800体 |
| --- | ---: | ---: | ---: |
| `dimension.getEntities()`（1回） | 12.5–30.0 | 40.0–60.0 | 240–400 |
| `dimension.getEntities({tags:["m"]})`（1回） | 17.5–35.0 | 30.0–80.0 | 80.0–320 |
| `entity.getAABB()` | 3.5–3.9 | 3.5–3.9 | 3.5–3.9 |
| `dimension.isChunkLoaded()` | 3.0–3.5 | 3.0–3.3 | 3.2–3.9 |
| `entity.getHeadLocation()` | 1.6–1.9 | 1.6–1.9 | 1.8–2.0 |
| `entity.location` | 1.6–1.9 | 1.6–1.8 | 1.6–1.9 |
| `entity.getRotation()` | 1.1–1.3 | 1.1–1.3 | 1.1–1.4 |
| `entity.getTags()` / `hasTag("m")` | 0.6–0.9 / 0.5–0.7 | 0.6–0.8 / 0.5–0.6 | 0.6–0.9 / 0.5–0.7 |
| `world.getEntity(id)` | 0.8–1.1 | 0.8–1.1 | 0.8–0.9 |
| `entity.id` / `typeId` / `isValid` / `dimension` | ≤0.6 | ≤0.5 | ≤0.5 |
| 製品 `host.entities()`（1回） | 648–703 | 2630–2960 | 11280–12040 |
| 製品 `selectEntities(@e[tag=m])`（1回） | 703–755 | 2800–3070 | 11800–13120 |
| 同、列挙済みの配列を返す偽ホスト（中核の絞り込みだけ） | 45.0–55.0 | 140–200 | 560–760 |
| 製品 `host.entityById()` | 18.6–19.8 | 18.4–20.0 | 19.1–20.0 |
| 製品 `selectEntities(@s)` | 24.1–25.4 | 24.1–28.3 | 25.1–27.1 |
| 同、偽ホスト | 3.5–4.3 | 3.5–4.3 | 3.6–4.4 |
| 製品 `readBlockCandidates()`（足元の石） | 31.4–33.7 | 32.3–35.4 | 33.0–35.2 |
| `dimension.getBlock()` | 11.9–13.6 | 12.1–13.7 | 12.4–14.3 |
| `block.permutation.getAllStates()` | 1.2–1.4 | 1.1–1.3 | 1.2–1.5 |
| `block.getComponent("minecraft:sign")` / `("minecraft:inventory")` | 0.6–0.8 / 0.6–0.7 | 0.6–0.8 / 0.6–0.7 | 0.6–0.8 / 0.6–0.7 |
| `block.matches("minecraft:stone")` | 0.7–0.8 | 0.6–0.7 | 0.6–0.8 |
| `objective.getParticipants()`（1回） | 5.0–7.5 | 20.0–30.0 | 80.0–160 |
| `objective.setScore(entity)` / `getScore(entity)` | 2.0–2.4 / 1.9–2.5 | 2.0–2.5 / 1.9–2.5 | 2.1–2.3 / 2.0–2.3 |
| 製品 `projectHolder()`（1保持者） | 29.1–31.1 | 95.3–108 | 365–376 |
| 製品 `readScores()`（1回） | 225–243 | 870–1030 | 3680–4480 |
| `runCommand("setblock …")` | 22.5–32.5 | 20.0–40.0 | 40.0–80.0 |
| 同、直前に `dimension.getEntities()` | 15.0–32.5 | 20.0–50.0 | 0.0–80.0 |
| 同、直前に製品 `host.entities()` | 40.0–62.5 | 90.0–190 | 280–600 |
| 同、直前に全エンティティの `setScore` | 10.0–32.5 | 20.0–70.0 | 0.0–120 |

- `host.entities()` は1体あたり約13〜15 µs。`getEntities` の列挙自体は1体0.3〜0.5 µsで、残りは全候補の属性（`getAABB`・`getHeadLocation`・`location`・`getRotation`・`getTags` など、1体約9 µs）の先読みと、オブジェクトの組み立て。一致数を1体にしても変わらない。中核の絞り込みは1体約1 µs。
- `host.entityById()` の約19 µsのうち、`world.getEntity`・`isValid`・`dimension`・`isChunkLoaded`・`location` で約6 µs、残りは `runtimeEntity` による属性の先読み。
- `readBlockCandidates()` の約33 µsのうち、計った BE API の合計は約16 µs（`getBlock` 約13 µs）。残り約17 µsは、この計測では分解していない（JS 側の対応表の照合、`attempt` の包み、候補の組み立てなど）。`block.matches` を使う照合（`matchBlock`）は `bedrockPredicate` が付いた条件だけが通り、今回の `if block … minecraft:stone` は通らなかった（`matchBlock` の呼出し0回）。
- `projectHolder()` は保持者1つの書き込みで objective の全参加者を走査する（同名の偽プレイヤーを消すため）。1保持者の費用が体数に比例し、全体数の保持者が変わった tick の投影は体数の2乗で増える。
- `runCommand` は単独では1回20〜80 µsで、体数による増加は小さい。直前に製品の `host.entities()` を呼ぶと、800体で280〜600 µsになった。`getEntities()` だけ、またはスコアの書き込みだけを前に置いた場合は増えなかった。#648 で原因が未特定だった200体の `runCommand` の増加（10〜15 → 71〜82 ms/tick）は、この「列挙で属性を先読みした後の `runCommand`」と同じ傾向。属性を読んだときに作られるオブジェクトの解放や GC が `runCommand` の中で起きているという説明は推定で、確かめていない。
- 1呼出し単位の測定は1 ms の分解能で、呼出し回数が少ない800体の値は粗い（25回で1 ms＝40 µs刻み）。`runCommand` の直前条件付きの行は1回ずつ1 ms 単位で測った合計。

## tick の差分から求めた1体あたりの費用

全一致の条件で、変種の差を「選ばれた1体×1行」あたりに割った値（µs）。3回の範囲。

| 段 | 求め方 | 50体 | 200体 | 800体 |
| --- | --- | ---: | ---: | ---: |
| `@e` の列挙（候補1体×1回） | enum の selectEntities ÷ (10×体数) | 17.6–21.2 | 15.4–16.1 | 17.0–17.8 |
| `as` の分岐と `add #c` | as − enum の中核残差 | 8.4–11.6 | 9.8–10.2 | 9.3–9.9 |
| `at @s` の参照 | at の `@s` selectEntities | 28.8–33.2 | 25.6–28.0 | 27.5–28.6 |
| `at` の中核 | at − as の中核残差 | 1.2–10.4 | 6.3–6.6 | 6.5–7.4 |
| `if block` の読み取り | block の `readBlockCandidates` | 34.4–37.2 | 31.2–32.5 | 31.7–33.6 |
| `if block` の中核 | block − at の中核残差 | 10.4–15.6 | 9.0–13.2 | 11.6–12.5 |
| `add @s` の参照 | self の `@s` selectEntities | 28.0–31.2 | 26.7–29.3 | 28.6–30.6 |
| `add @s` の中核 | self − as の中核残差 | 8.4–14.4 | 10.0–11.2 | 10.0–12.5 |
| スコア投影（変わった保持者1つ、tick 末に1回） | self の `project` ÷ 体数 | 40.0 | 108–109 | 384–395 |

- `@s` の参照は1回約27〜30 µsで、そのうち `host.entityById()` が約23〜25 µs。#583 の行は1体につき `@s` を2回引くため、選ばれた1体あたり約55〜60 µsが `@s` になる。
- tick ごとの同期（`syncScores` 2回）は50・200・800体で0.8–1.6・2.4–3.0・8.3–9.0 ms、確定（`commitState`）は0.6–1.0・2.0・8.3 ms。`snapshot` と、同期・投影・中核以外のホストの残りはどの条件も約2 ms以下。#647 で最大だった `hostMs` は #648 で省いた native 前の投影で、現在はこれらの合計（50体以上の全一致では大半がスコア投影）。
- native の変種で `runCommand` は1回あたり50体で120〜220 µs、200体で220〜280 µs、800体で700〜870 µs（1体一致の800体では1,370〜1,570 µs）。同じ setblock の単独の値（20〜80 µs）より大きい。
- 少数一致では列挙が支配的だった。1体一致の score 変種の tick 全体に占める `@e` の selectEntities の割合は、50体で63〜68 %、200体で81〜83 %、800体で86〜88 %（`@e` 1回あたり0.9〜1.0・3.1〜3.3・15.1〜16.3 ms）。
- 800体・全一致の score 変種（10行、選ばれた1体×1行が8,000）は1488〜1509 ms/tick。内訳は `@s` 462〜475、中核残差303〜325、スコア投影301〜310、`readBlockCandidates` 243〜260、`@e` 136〜142 ms。

## タグ絞り込みの照合（候補の絞り込みを検討するための事実）

`getEntities({tags:["m"]})` と、`getEntities()` を `hasTag("m")` で絞った結果を、ID の並びで比べた（3回とも同じ結果）。

- 50・200体の全条件と、800体の全一致・1体一致の初期状態では、並びが一致した。**800体・80体一致では、3回とも初期状態から並びが異なった**。800体・全一致でも、生成・タグ変更・削除の後の並びが異なった。BE のタグ絞り込みを使うと、走査順（ランタイムは「任意順はホストの列挙順を保つ」としている）が変わる場合がある。
- 同じ tick 内の変化はどちらの経路にもすぐ現れた：新しく生成してタグを付けた体は両方の末尾に現れ、`addTag`・`removeTag`・`remove()` は直後の問い合わせに反映され、`teleport` 後の `location` は新しい座標だった（全条件）。
- `getEntities()` の並びは生成順と一致しなかった（全条件）。
- ロード範囲外と別 dimension の扱いはこの計測では照合していない（`@s` の直接参照の照合は #647 の `selector-executor.servers.test.ts`）。

## 50 msに近づけるための優先順位

各対処による削減は、上の1回あたりの費用からの推定で、実装して測っていない。#583 の200行・200体（`@e` 40行、選ばれた1体×1行が8,000）を例に、上の単価で積むと約1,150 ms/tick（実測1409〜1448 ms、#648 の改善後）で、`@s` 約440、`if block` 約340（読み取り約256＋中核約88）、`as`・`at`・`add` の中核約220、`@e` 約130、投影約21 msになる（推定）。

1. **エンティティ属性の先読みをやめる**（`@s` と `@e` の両方、[#675](https://github.com/tapu18/mc-je2be-map-converter/issues/675)）。`@s` 1回の約27 µsのうち約20 µsと、`@e` の候補1体の約15 µsの大半が、使わない属性の先読み。必要な属性だけを読む形にすると、`@s` は `getEntity`＋`isValid`＋`dimension`＋`isChunkLoaded`＋`location`＋`getRotation` で約8 µs、`@e[tag=…]` の候補は列挙＋タグで約1.5 µsになる見込み（推定）。上の例で約400 msの削減。列挙後の `runCommand` の増加も小さくなる見込み（推定）。
2. **`if block` の読み取り**（[#676](https://github.com/tapu18/mc-je2be-map-converter/issues/676)）。製品の `readBlockCandidates` は約33 µsで、`getBlock`＋`matches` の約14 µsの倍以上。Java の状態に一意に対応する BE の状態で照合できる条件は `matchBlock` を通し、それ以外は読み取りの JS 側の費用を減らす。上の例で約150 msの削減（推定）。
3. **スコア投影の2乗の解消**（[#677](https://github.com/tapu18/mc-je2be-map-converter/issues/677)）。`projectHolder` の全参加者走査を、1回の投影で objective ごとに1度にする。200体で約21 ms、800体で約310 ms/tick の投影が、保持者数に比例する費用（1保持者数 µs）になる見込み（推定）。
4. **少数一致の `@e` の候補絞り込み**（[#678](https://github.com/tapu18/mc-je2be-map-converter/issues/678)、#675 の後に効果を測って判断）。1体一致では tick の63〜88 %が列挙。BE のタグ絞り込みは800体・80体一致で並びが変わるため、そのまま使わずに走査順を保つ方法が必要。1の後では、候補1体の費用が列挙とタグの約1.5 µsになり、絞り込みの必要性は下がる（推定）。

1〜3をすべて行っても、全一致で選ばれた1体×1行あたりの費用は約60〜70 µs残る見込みで（`as`・`at`・`if block`・`add` の中核約37 µs、`@s` 2回約16 µs、`getBlock`・照合約14 µs）、200行・200体の8,000では約500 ms/tick になる（推定）。50 msに入れるには、1体×1行あたり約6 µs以下が必要で、分岐ごとの解釈を残す限り届かない見込み。分岐の上限と診断は [#649](https://github.com/tapu18/mc-je2be-map-converter/issues/649) が扱う。

## 計測上の制約

- `Date.now()` の分解能は1 ms。3回目の50体・1体一致の self 変種で、1サンプルの `@s` の計時が −3 ms になった（819サンプル中1件、他の区分は0以上）。WSL2 の時計の補正で `Date.now()` が戻ったと推定する。計時ラッパーと時刻取得の費用を含む。
- tick の差分は、変種の間で他の費用が同じだという前提の推定。50体の `at` の中核（1.2–10.4 µs）のように、差が小さい区分は揺れが大きい。
- 高負荷の条件はサンプルが少なく（800体は3 tick）、長期の分位は分からない。BDS 全体の tick 費用、クライアント、プレイヤーがいる場合の費用は測っていない。OS は専有していない。
