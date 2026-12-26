# エフェクトの NBT と、関数の行の読み方の 1.20.1 と 1.20.2 の差（#1668）

2026-12-27、公式サーバー 1.20.1 と 1.20.2 に同じ NBT とコマンドを渡し、保存された値と条件の成否を記録した。

- 根拠: [`versioned-grammar-effects-1-20.servers.test.ts`](../../../packages/bridge/src/versioned-grammar-effects-1-20.servers.test.ts)、入力 [`cases.ts`](../../../packages/bridge/src/effects-1-20/cases.ts)、記録 [`java.json`](../../../packages/bridge/src/effects-1-20/java.json)
- 変換器の直し方との照合は [`effects-1-20.data.test.ts`](../../../packages/bridge/src/effects-1-20.data.test.ts)（番号と名前の対応 33 種、`nbt=` の 22 例）

## キーと値

| 持ち主 | 1.20.1 | 1.20.2 |
| --- | --- | --- |
| モブ | `ActiveEffects: [{Id: 1, Amplifier: 1b, Duration, Ambient, ShowParticles, ShowIcon, HiddenEffect}]` | `active_effects: [{id: "minecraft:speed", amplifier: 1b, duration, ambient, show_particles, show_icon}]` |
| `area_effect_cloud` | `Effects`（要素は同じ） | `effects` |
| 矢、ポーションのアイテムの `tag` | `CustomPotionEffects` | `custom_potion_effects` |
| ムーシュルーム | `EffectId: 1`・`EffectDuration` | `stew_effects: [{id, duration}]` |
| ビーコン | `Primary: 1`・`Secondary: 10`、効果なしは `-1` | `primary_effect: "minecraft:speed"`・`secondary_effect`、効果なしはキーがない |

どちらの版も、もう一方の版のキーを書いても無視する。スプラッシュポーションと雲も、その版のキーのときだけ隣のブタに効果が付いた。
怪しいシチューの `Effects: [{EffectId, EffectDuration}]` は #1669 で測った。

## 1.20.1 の書き込み

- `Id` はどの数値型でも読み、小数は切り捨てる。文字列・知らない番号・`0`・`Id` のない要素は、その要素だけなくなる
- 負の `Amplifier` は `0` になる
- `ActiveEffects` がリストでなければ、効果は付かない
- `data merge`・`data modify … set` は、書いた効果を足すだけで、元の効果を消さない。`data remove entity @s ActiveEffects` も効果を消さない

## 1.20.1 の条件

- `Id` は int として保存されるため、`{Id:1}` だけが一致し、`{Id:1b}`・`{Id:1s}`・`{Id:"minecraft:speed"}` は一致しない
- パターンの要素は順序によらず、1 つずつ別々に探す。同じ要素を 2 つ書いても、効果が 1 つあれば一致する
- `{ActiveEffects:[]}` は、効果のあるモブに一致しない
- `{active_effects:[…]}` は一致しない

## 関数の行

`.mcfunction` の行末の `\` とマクロ行は 1.20.2 からの機能。1.20.1 では、行はいつも改行で終わり、`$` で始まる行は知らないコマンドになる。読めない行があれば関数ごと読み込まない。
`say trailing \` や `# comment \` の次の行は、1.20.1 では独立した行として動く。

- 根拠: [`mcfunction-continuation.servers.test.ts`](../../../packages/bridge/src/mcfunction-continuation.servers.test.ts)（21 の関数を 26.3・1.20.4・1.20.1 で記録し、読み込みの成否と失敗した行番号を変換器と照合する）

## BDS との照合

1.20.1 で記録した [convert/effects-1-20-1](../../../scenarios/convert/effects-1-20-1.json) を変換し、BDS 1.26.71.1 で照合して、すべてのスコアが一致した。
`nbt=`・`nbt=!` の 11 例、predicate の `nbt`、雲の `Effects` が付ける効果、行末の `\` を含む関数、コマンドブロックの条件を比べた。
