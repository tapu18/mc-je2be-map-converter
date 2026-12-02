# scoreboard の評価基準（#385）

Java 26.3 + Carpet と BDS 1.26.66.1 の [実サーバーテスト](../../../packages/runtime-host/src/holders.servers.test.ts) で、Java の保存データを読み、同じ操作後の Bedrock のランタイム値、ネイティブ値、保存値と比較した。Java にあらかじめ存在した `deathCount` は初期化データで渡し、残りの基準はランタイムで作成した。操作前に Bedrock がテストプレイヤーに値を作っていないことも調べた。

| 操作 | Java のスコア | Bedrock の照合 |
| --- | ---: | --- |
| 非騎乗のプレイヤーがニンジン付きの棒、歪んだキノコ付きの棒を空中で1回ずつ使用 | 各1 | `itemUse` から各1 |
| サバイバルでオークの原木、鉄鉱石、小麦、赤色・茶色のキノコを1個ずつ破壊 | 採掘が各1 | `playerBreakBlock` から各1 |
| 上記のうち茶色のキノコに石のツルハシ、残り4ブロックに鉄のツルハシを使用 | 鉄の使用4、石の使用1 | 破壊直前のアイテムから鉄の使用4、石の使用1 |
| プレイヤーが1回死亡後に退出 | `deathCount`、`custom:deaths`、`custom:leave_game` が各1 | `entityDie`、`playerLeave` から各1 |
| スニーク開始前と、開始後に継続してスニークした区間の比較 | 開始前の `sneak_time` は未設定。継続中は `play_time` と `sneak_time` が同じ差分 | 開始前は `play_time` のみ増加。継続した10 tick で両方が10増加 |

Carpet は `/kill <偽プレイヤー>` を退出として扱い、Java の死亡スコアが付かなかった。比較では参加直後の無敵時間が解けた後に `/damage … minecraft:generic_kill` を成功させた。固定版の試験では死亡時に Carpet が偽プレイヤーを退出させた。Bedrock では GameTest の擬似プレイヤーに死亡と退出を送った。

別の BDS の試行では、2個のゾンビのスポーンエッグを持ち、石の上面に使うと、残数は1になった。ゾンビの `entitySpawn` は原因 `Spawned` で、石に対する `playerInteractWithBlock` も発生した。空中に使用する GameTest の試行では `itemUse` が出たため、操作面によって検出に使えるイベントが変わった。
