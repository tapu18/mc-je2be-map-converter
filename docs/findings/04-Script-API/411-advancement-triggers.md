# Java の進捗トリガーと BDS の通知（#411）

Java 26.3（Fabric Carpet 26.3+v260915）、BDS 1.26.66.1、型定義 `@minecraft/server@2.12.0-beta.1.26.66-stable`、GameTest 1.0.0-beta での実測。根拠は [Java の報酬計測](../../../poc/advancement-triggers/java.servers.test.ts) と [結果](../../../poc/advancement-triggers/results-java.json)、[BDS の入力計測](../../../poc/advancement-triggers/bedrock.servers.test.ts) と [結果](../../../poc/advancement-triggers/results-bedrock.json)。

Java は `tick freeze` と `tick step` で進め、報酬関数が記録した `gametime` から操作コマンドが記録した値を引いた。以下の報酬時点はその差分。各試行の最後の報酬が記録した `gametime` は直近の `minecraft:tick` 関数タグ内の値より 1 大きかった。BDS は Script API の操作呼び出し時点を 0 とした `system.currentTick` の差と、`system.runInterval(..., 1)` に対する観測順を記録した。Java と BDS はそれぞれ別の時計であり、数値は各環境の操作からの経過を示す。

| Java の trigger | Java 26.3 の報酬 | BDS 1.26.66.1 で取れたデータと欠測 |
| --- | --- | --- |
| `impossible` | 待機中は 0 回。同じ進捗を連続して grant すると、最初の grant と同じ `gametime` に 1 回。 | 待機中は周期サンプルのみ。変換側の明示的 grant に対応するネイティブ通知はこの実験の購読対象にない。 |
| `inventory_changed` | ホットバーへのエメラルド設定と、同じ関数内でダイヤを設定してエメラルドへ戻す操作の両方で報酬が操作時点に発火。 | `afterEvents.playerInventoryItemChange` が同じ tick にスロット、変更前後のスタックを通知。一時的なダイヤは通知ペイロードに残る。通知の中でスロットを再読すると、2 つの通知とも最後に設定したエメラルドだった。剣の攻撃では ID と個数が同じまま耐久値が変化した。 |
| `location` | 入域後、20 tick 間隔で発火。入域と退出を同じ関数内で行った試行では 0 回。 | `Player.location`、ディメンション ID、足元のブロックとバイオームの ID を周期内で取得。テレポートによる入域は次のサンプル（+1）で観測され、同じ呼び出し内で入って戻ると観測されなかった。 |
| `using_item` | 弓を使うと +1 から +6 まで、毎 tick の取り消し後に計 6 回発火。棒では 0 回。 | リンゴで `itemStartUse` が 0、明示中断で `itemReleaseUse` と `itemStopUse` が +6。開始と停止にはプレイヤー、対象スタックと残り時間があった。棒は `itemUse` が届いても `itemStartUse` が届かなかった。矢を持たせた弓で GameTest の `useItemInSlot` は false を返し、開始通知を観測できなかった。 |
| `consume_item` | リンゴを食べると +32 に 1 回発火し、所持数は 2 から 1。 | `itemCompleteUse` が +32 に消費前のリンゴ 2 個を返した。同じ tick の周期サンプルと完了コールバック中のスロット再読は減少後の 1 個を返し、その後に `itemStopUse` と 2→1 の在庫通知が続いた。+6 で中断した試行では完了も個数減少も届かなかった。 |
| `player_interacted_with_entity` | Carpet の右クリックで Java の `interaction.timestamp` が書き込まれ、報酬は 0 回。クライアント入力に対する報酬時点はこの経路では測定できない。 | GameTest の `interactWithEntity` が牛に小麦を使うと個数が減り、カスタム対象では `dataDrivenEntityTrigger` が同じ tick に対象を返した。どちらも `playerInteractWithEntity` の before/after は届かず、カスタム通知のペイロードから操作したプレイヤーや手のスタックは取得できなかった。 |
| `player_hurt_entity` | 牛への Carpet の近接攻撃で +1。プレイヤーを攻撃者にした `damage` で同じ `gametime`（差分 0）に 1 回。攻撃者を指定しない `damage` で 0 回。 | 牛の近接攻撃では `entityHurt` の before/after が操作と同じ tick。プレイヤー、対象、ダメージ量、原因を取得。プレイヤーを owner にした矢の衝突では `entityHurt` から矢の種別とプレイヤーを取得。発射から +1 の例では、before → 周期サンプル → after。攻撃者なしのスクリプトダメージでも通知が届き、攻撃者は一致しなかった。キャンセルしたカスタム対象への近接攻撃は `entityHitEntity` が届き、`entityHurt` は before までだった。 |
| `tick`（追加対照） | 毎 tick 取り消すと、ステップした 4 tick それぞれで発火。 | 試行中の周期サンプルは次の tick から毎 tick 届いた。 |

対象を行動と結び付けられないケースの追加観測は [#490 の実測](../55-interaction-のクリックと当たり判定-490/) を参照。
