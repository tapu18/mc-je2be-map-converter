# 既定の Health の実機テストの揺れ（#696）

Java 26.3 で実測。根拠は `packages/bridge/src/java-default-health.servers.test.ts`（修正前は 2026-12-07 にローカルで調査用の出力を足した写しを7回流して3回失敗し、修正後は10回連続で成功）。

## 実測

- `execute positioned 8.5 -60 8.5 summon magma_cube run data get entity @s Health` を6回続けると、1 と 16 が混ざって返った。
  3回の召喚がそろうことは珍しくなく、値のそろい方で判定すると `slime`・`magma_cube` が表に入る（修正前の失敗：`expected …(89) to deeply equal …(88)`）。
- NBT 付きの `summon minecraft:slime … {Tags:[…],NoAI:1b,PersistenceRequired:1b}` を20回行うと、20回とも `Size` 0、Health 1.0 だった。
- 全種類を (8.5, -60, 8.5) に召喚して `kill @e[type=!player]` した後には、(8, -60, 8) に `minecraft:snow` が残り、
  落とし物（Rotten Flesh、Gold Nugget）が1〜4個残ることがあった（いずれもブロック名の一覧を `execute if block` で調べ、エンティティを1つずつ読んだ）。
- その場所で続けて召喚した villager が満タンでなくなる失敗が起きた（`hp_villager: … expected false to be true`）。
  場所を (40.5, -60, 40.5) に移し、召喚前に `kill @e[type=!player]` と `fill … air` で片付けた後は、10回とも満タンと判定された。
  体力を減らした原因そのものは特定していない。CI で起きた `hp_slime: []`（slime が見つからない）はローカルでは再現しなかったが、同じ片付けの対象になる。

## テストの扱い

`slime`・`magma_cube` は名前で表の測定から除く。それ以外の種類で召喚ごとに値が変わった場合は、表に載せられないため失敗にする。
保存のテストは前のテストの残り物から離れた場所を片付けてから召喚する。
