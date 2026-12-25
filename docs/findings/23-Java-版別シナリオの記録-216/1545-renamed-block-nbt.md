# 改名されたブロックを書いた NBT（#1545）

2026-12-26、Java 1.20.4 で記録し、変換して BDS で実測した。シナリオは [convert/renamed-block-nbt-1-20-4](../../../scenarios/convert/renamed-block-nbt-1-20-4.json)。
どれもブロック名は `minecraft:chain`（1.21.9 で `iron_chain` に改名）。

| 文（1.20.4 のワールド） | 実行する場所 | 直す前の BE | 直した後の BE |
| --- | --- | --- | --- |
| `summon falling_block … {BlockState:{Name:"minecraft:chain",…}}` | 関数・コマンドブロック | 着地しても空気のまま | 一致 |
| `summon falling_block … {BlockState:{Name:"chain"}}`（名前空間と状態を省く） | 関数 | 着地しても空気のまま | 一致（`axis=y`） |
| `if entity @e[type=falling_block,nbt={BlockState:{Name:"minecraft:chain",…}}]` | 関数 | 不成立（Java は成立） | 一致 |
| `if data entity <block_display> {block_state:{Name:"minecraft:chain",…}}`。表示は保存済み・`summon`・`data merge`・`data modify … set value` の4種 | 関数 | 一致 | 一致 |

ブロック表示の条件は、書く側と条件の両方が `chain` のままでも成立するため、このシナリオでは改名の漏れを見つけられない。
今の名前で持つことは `normalize-command.test.ts` と `placed-entities.test.ts` で確かめる。
