# 保存エンティティの既定の Health（#665）

Java 26.3 で実測。根拠は `packages/bridge/src/java-default-health.servers.test.ts`（2026-12-05 に3回実行し、3回とも成功）。

## 実測

- 登録済みの全エンティティ種類を `execute positioned … summon <種類> run data get entity @s Health` で召喚と同じ tick に読み、
  種類ごとに3回召喚した。値が毎回同じだった種類の値は、変換器の表 `JAVA_DEFAULT_HEALTH`
  （`packages/converter/src/java-default-health.ts`）と完全に一致した。
  `slime`・`magma_cube` は召喚ごとに値が変わったため表に載せていない。
- 召喚した zombie・horse・slime・villager は、`save-all flush` の後も Health と `max_health` 属性の組から満タンと判定された。
  `damage … 3` を与えた zombie は満タンでないと判定された。
- Java は満タンの生き物でも Health を保存する。配布マップ17ワールドで、満タンの Health を変換時に除いた後の
  エンティティ警告を数えると、Health の近似警告は 810 件から 20 件、`UNCLASSIFIED` は 1,953 件から 0 件になった
  （`collectPlacedEntities` → `collectWarnings`、原本は読み取りのみ）。

## 変換の扱い

満タンの Health は変換時に除き、BE の既定の体力（満タン）に任せる。基準は保存された `max_health` の基礎値、
なければ上の表。修飾子付きの `max_health` や表にない種類は満タンと判定せず、従来どおり近似して警告する。
