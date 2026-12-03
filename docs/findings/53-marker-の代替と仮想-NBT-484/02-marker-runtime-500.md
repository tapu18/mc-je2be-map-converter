## marker の変換・復元・永続化（#500）

Java 26.3、BDS 1.26.66.1、`@minecraft/server` 2.12.0-beta.1.26.66-stable。

[変換シナリオ](../../../scenarios/convert/marker.json)を Java で実行した[正解データ](../../../scenarios/convert/marker.java.json)と、変換後の BDS の観測が一致した。保存済みと NBT 付き summon の marker を Java 型＋タグで選び、`data.value`・入れ子を読み、更新した。NBT なしの summon も選択できた。runtime の `execute as … at @s` で金ブロック、BE に残す `tag`・`execute as … at @s` でダイヤモンドブロックを配置し、`kill` 後の不在を確認した。変換レポートでは2体を配置予定とし、`entities.skipped` は空だった。

[永続化実機テスト](../../../packages/runtime-host/src/marker.servers.test.ts)では、初期化済みの印と進捗を戻して再起動しても、保存済み2体の BE ID は変わらず、二重生成されなかった。召喚した個体の `data` について、9007199254740993L、short、byte のリスト、大きな Unicode 文字列（`あ😀` × 9000）を分割保存し、data と Tags を変更した後、再起動して全プロパティ・タグ・座標・BE ID の一致を確認した。型付きの long は bigint として完全一致した。同じ Java UUID の再召喚は失敗し、個体数は増えなかった。kill 後に同じタグで召喚した個体には古い data が混入せず、さらに再起動しても削除済み個体は戻らなかった。

既存の [calls シナリオ](../../../scenarios/datapack/calls.json)も、marker 実行者の nearest / furthest 順による記録 `[1,2,3,3,2,1]` を含めて Java 正解と完全一致した。BDS の起動直後、チャンク読み込み前の召喚は `LocationInUnloadedChunkError` で失敗した（操作を `return run summon …` に置き換えて成否を捕捉）。召喚前に20 tick 待つと成功したため、このシナリオには読み込み待ちを置き、marker 未対応という旧 knownDiffs を除いた。

再実行：

```sh
npm run test:servers -- packages/runtime-host/src/marker.servers.test.ts packages/bridge/src/scenario/scenarios.servers.test.ts -t marker
```
