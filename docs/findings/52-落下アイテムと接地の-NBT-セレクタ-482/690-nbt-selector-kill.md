## nbt= 付きセレクタの kill と代表マップの鍵（#690）

### 原因

代表マップ区画4（entities）で、正しい鍵（`minecraft:amethyst_shard` ×2）を落としても扉が開かなかった。原因は、アイテムの仮想 NBT の読み取りや `spawnItem` で出したアイテムではなく、変換器が鍵を受け付けるリピートチェーンを丸ごと実行しなかったこと。

- 変換レポートは、そのリピートブロック（`4,-58,43` など3部屋分）を `CHAIN_UNSUPPORTED`「ランタイム実行・BE への委譲ともに未対応: kill」と報告した。呼び出し先の `accept_key` 1行目の `kill @e[…,nbt={Item:{…}},limit=1]` は、`nbt=` を BE のセレクタに書けないため委譲できず、ランタイムにも `kill` の実装がなかった。
- このため、誤った個数・誤ったアイテムでも正しい鍵でも条件は評価されなかった。誤入力で Java と一致したのは、Java も受け付けなかったからである。
- BDS 1.26.66.1 で鍵を出した直後と 1〜5 tick 後に `minecraft:item` を列挙した。鍵は `5.5,-57,45.5` に止まり、`amethyst_shard` 2個の `EntityItemComponent.itemStack` を持っていた。ずれや個数の違いはなかった。

### 対処と照合

ランタイムは、`nbt=`・`advancements=`・`predicate=` を含む `kill <セレクタ>` を自分で評価する。セレクタで選んだ実体ごとに BE の `kill @s` をその実体から実行し、委譲した `kill` と同じ効果にする。対象がなければ Java と同じく失敗する。Script API で実体を消すため、変換器は `summon` と同じく、このチェーンをその tick のコマンドブロックの後に回す（`CHAIN_RUNTIME_DEFERRED_NBT`）。

- Java 26.3 では、リンゴ3個・1個、羽根3個・1個の落下アイテムに対し、`nbt={Item:{id:"minecraft:apple",count:3}}` の `kill` が1個体、`count:64` が0個体（`No entity was found`）、`nbt=!{Item:{id:"minecraft:apple"}}` が2個体を消し、1個体が残った（[記録](../../../packages/bridge/src/scenario/entity-nbt-selector.java.json) の `kills`）。BDS 1.26.66.1 の生成パックのランタイムも同じ数を消し、同じ数が残った（[実機テスト](../../../packages/runtime-host/src/entity-nbt-selector.servers.test.ts)、3回通過）。
- 代表マップ区画4を `node packages/bridge/src/representative-map/main.ts <出力先> --entities` で変換して BDS で動かすと、3部屋とも `ready`〜`opened`・`repeated` と `exit` が Java と一致した。残る差分は `prepared`・`routed`・`inspected` の marker の種類（`je2be:marker` と `minecraft:marker`）だけである（#694、[基準](../../../packages/bridge/src/representative-map/bedrock-baseline.json)、[実機テスト](../../../packages/bridge/src/representative-map/entities.servers.test.ts)は9回中8回通過し、1回は基準の検査に失敗した。失敗した回の詳細は残っていない）。
- BDS では、`clear`・`reset` で `kill` した兜付きの armor_stand から兜のアイテムが落ち、鍵の台座から約 1.7 ブロック先に残った。Java 26.3 では兜付きの armor_stand を `kill` してもアイテムは残らなかった。ランタイムの `kill` は #709 で防具立てから装備を落とさなくなった（[記録](../05-コマンドの意味の違い/709-armor-stand-kill-drops.md)）。
