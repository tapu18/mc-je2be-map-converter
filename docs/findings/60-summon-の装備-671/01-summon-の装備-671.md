## summon の装備（#671）

| 事実 | 根拠 |
| --- | --- |
| Java 26.3 で `summon armor_stand … {equipment:{head,chest,legs,feet,mainhand,offhand}}` した防具立てと、保存エンティティとして変換した同じ防具立ての6スロットを、BDS 1.26.66.1 の変換後ランタイムが `data modify storage … set from entity … equipment.<slot>{id:"…"}.id` で Java と同じ ID として読める（頭 diamond_helmet、胴 iron_chestplate、脚 leather_leggings、足 golden_boots、主手 iron_sword、副手 shield） | `scenarios/datapack/entity-initial-state.json`（必須観測 22 件一致、2026-12-05、3回連続成功） |
| 固定版の Geyser 対応表では `minecraft:stick` と `minecraft:debug_stick` が同じ BE の `minecraft:stick` に当たるため、Script 用の一意な対応表（`scriptItemMappings`）に `minecraft:stick` がない。summon の主手に `minecraft:stick` を指定すると、#671 の最初の実装では召喚全体が `no unambiguous Bedrock item mapping for minecraft:stick` で失敗し、保存エンティティ側でも主手の `equipment.mainhand{id:"minecraft:stick"}.id` が読めなかった。現在の実装では、summon は一意に対応しない装備だけを省いて警告する | BDS のログ（2026-12-05、`servers/bedrock-last.log`）と `servers/mappings/mappings.json` の行 |
| 代表マップ区画4（`--entities`）で、room-1-inspected から room-1-before-key までの観測点が Java と一致した。次の room-1-opened は別の原因で一致しない（#690） | `node packages/bridge/src/representative-map/main.ts <出力先> --entities`（2026-12-05、PR #689 のブランチ） |
