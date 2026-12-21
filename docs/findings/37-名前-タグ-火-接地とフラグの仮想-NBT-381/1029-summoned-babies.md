## 召喚・再配置した mob の幼体（#1029）

Java 26.3 と BDS 1.26.70.3 で、対象の種類を1種 200 体ずつ召喚して幼体を数えた（[baby-spawn の PoC](../../../poc/baby-spawn/baby-spawn.servers.test.ts)、[Java の結果](../../../poc/baby-spawn/java.json)、[BDS の結果](../../../poc/baby-spawn/bedrock.json)）。BDS の割合は `Dimension.spawnEntity` と `summon` コマンドの 200 体ずつを合わせた値。どちらも1回の測定で、実行ごとに揺れる。PoC は `JE2BE_BABY_RECORD=1` を付けたときだけ動く。

### 幼体が出る割合

| 召喚の仕方 | Java 26.3 | BDS 1.26.70.3 |
| --- | --- | --- |
| NBT 付きの `summon` | どの種類も 0 | NBT を渡せず、割合は下の行のとおり |
| ゾンビ・ハスク・ドラウンド・村人ゾンビ・ゾンビピグリン | 3〜6% | 2〜7% |
| ホグリン・ゾグリン・ピグリン | 19〜21% | 3〜5% |
| ストライダー | 本体は 0。約1割に幼体が同乗する | 本体と同乗者を合わせて約半数が幼体。約1割に幼体が同乗する |
| 牛・豚・羊・鶏・村人・キツネなど | 0 | 2〜7% |
| オオカミ・カメ・ラマ・シロクマ・イルカ・オウムガイ | 0 | 9〜12% |
| ウマ・ロバ・ラバ・ネコ・ウサギ・ヤマネコ・スケルトンホース・ゾンビホース | 0 | 18〜29% |
| ウーパールーパー・行商人 | 0 | 0 |

- オタマジャクシは BDS では必ず `minecraft:is_baby` を持つ。Java の `is_baby` は偽。
- Java の述語 `is_baby` は、値を `true` にしても、ボート・矢・表示エンティティなど生き物でない種類では成り立つ。

### BDS で年齢を指定する手段

- `spawnEvent`（`summon` の最後の引数も同じ）は、既定の `minecraft:entity_spawned` の代わりに起こる。知らない名前でもエラーにならず、どちらのイベントも起こらない個体が出る。
- `minecraft:entity_born` を渡すと、測ったすべての種類で 40 体中 40 体が幼体になった（村人ゾンビは `zombie_villager_v2` の場合）。
- 成体になるイベントを渡すと、`minecraft:entity_spawned` が選ぶ柄・職業・羊の色などが付かない種類があった。
- 幼体かどうかは、出した tick のうちに `minecraft:is_baby` で読める。
- ゾンビの仲間は、出した後に `minecraft:as_adult` を起こしても成体にならなかった。
- ヤマネコは、既定のイベントで出すと次の tick に子が増えることがある（200 体で 54 体と 46 体）。`minecraft:ageable_grow_up` で出すと増えず、体力と速さは既定のイベントの成体と同じだった。
- `spawnEntity` に `minecraft:villager`・`minecraft:zombie_villager` を渡すと、次の tick に全個体が別の個体へ置き換わった。`summon` コマンドでは起こらない。

### ランタイムの扱い

| 場面 | 扱い |
| --- | --- |
| 再配置、NBT 付きの `summon` | `Age` が負か、`IsBaby` が真なら幼体、それ以外は成体で出す。0 でない `Age` は #970 の数え方に引き継ぐ |
| NBT なしの `summon`・`execute summon` | Java が幼体を出さない種類は成体、ホグリン・ゾグリン・ピグリンは 20% を幼体で出す。ゾンビの仲間は割合が近いので BE に任せる |
| 成体で出す | 幼体が出たら取り除き、同じ tick に出し直す。ヤマネコは `minecraft:ageable_grow_up` で出す |
| 幼体で出す | `minecraft:entity_born` で出す。柄などは BE の既定になる |
| コマンドブロックのチェーン | BE で割合が違う種類の `summon` を含むと、ランタイムで動かす |
| オタマジャクシ・行商人の `Age` | 警告を出して省く |

[entity-age](../../../scenarios/datapack/entity-age.json) の後半（関数と再配置）と [execute-summon-chain](../../../scenarios/convert/execute-summon-chain.json)（チェーン）で、Java の記録と BDS が既知の差分なしで一致した（3回）。無作為に出る種類の割合と同乗者は [entity-age.servers.test.ts](../../../packages/runtime-host/src/entity-age.servers.test.ts) で確かめた。`datapack/predicates` の BE 比較は、変更前に約1割で揺れていたが（#915）、20 回続けて成功した。
