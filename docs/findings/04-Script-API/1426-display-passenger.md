# 表示エンティティに乗せた mob（#1426）

Java 26.3 と BDS 1.26.71.1（`@minecraft/server` 2.11.0）で確かめた。表示エンティティの代替（`je2be:text_display` など）に `minecraft:rideable` の席を1つ置き、`addRider` で乗せる。**実クライアントでの見え方は測っていない**。

根拠の「シナリオ」は `scenarios/datapack/display-passenger.json`（Java の記録と BDS の照合）、「種類のテスト」は `packages/runtime-host/src/passengers.servers.test.ts`、「一時プローブ」は 2026-12-25 に両サーバーで1回ずつ流した観測で、スクリプトは残していない。

| 事実 | 根拠 |
| --- | --- |
| Java では、台を `tp` すると同じ tick の次のコマンドから乗客の位置も動く。BDS では、乗客は付いてくるが Script API の `location` は 1 tick 遅れる。ランタイムは乗客の位置として台の位置を返す | シナリオ、一時プローブ |
| 村人は台の位置にちょうど座る（両版）。BDS では `bogged`・`drowned`・`evoker`・`husk`・`parched`・`piglin`・`piglin_brute`・`pillager`・`skeleton`・`stray`・`vindicator`・`wither_skeleton`・`zombie`・`zombie_villager`・`zombified_piglin` が 0.5 低く、`endermite` が 0.2 高い | 種類のテスト |
| Java 26.3 のゾンビは、召喚の直後は台の位置、次の tick から 0.7 低い位置になる。BDS では 0.5 低いため 0.2 ずれる | 一時プローブ |
| 乗客を `tp` すると、両版とも台から降りる | シナリオ |
| 乗客を `kill` した後も、死体が消えるまで `Passengers[0]` と `on passengers` は成り立つ（両版とも 20 tick 前後） | シナリオ、一時プローブ |
| 台を `kill` すると、Java では乗客がその場で乗り物なしになる。BDS では次の tick まで乗った扱いが残るため、ランタイムは倒した台を乗り物に数えない | シナリオ |
| 組は BDS の再起動の後も残る | シナリオ、種類のテスト |
| BDS で、乗客のいる台を別のディメンションへ `teleport` すると `needs to dismount passengers before teleporting to a different dimension!` で失敗する | 一時プローブ |
| BDS で `creaking`・`warden` は席に乗らず、`enderman` は乗ってもすぐ降りた | 一時プローブ |
| `goat`・`panda`・`piglin_brute` は `mob` ファミリーを持たない。席の `family_types` に `goat`・`panda`・`piglin` を足すと乗る | 一時プローブ、種類のテスト |
| `cod`・`salmon`・`pufferfish`・`tropical_fish` は、`family_types` に自分のファミリー `fish` を足しても `addRider` が `false` を返す | 種類のテストの途中の実行（この4種を含めた版） |
