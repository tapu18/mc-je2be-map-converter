# interaction の代替（未承認の提案）

[#490](https://github.com/tapu18/mc-je2be-map-converter/issues/490) の比較。Java 26.3（Fabric + Carpet）と BDS 1.26.66.1 で、合成ワールドの同じ対象に右クリックと左クリックを試した。[PoC](../../poc/interaction/) に再現手順となるテストと [BDS の記録](../../poc/interaction/results.json) がある。

## BDS で比較した候補

| 観点 | 当たり判定用のカスタム個体 | 防具立てによる近似 |
| --- | --- | --- |
| 幅・高さ | `minecraft:collision_box` を 0.5 × 0.5 から 2.5 × 1.5 に切り替えると、横 0.9 と高さ 1.2 のレイが外れから命中に変わった。外側の対照のレイは外れた。 | 中心と高さ 1.2 のレイは命中し、横 0.9 のレイは外れた。PoC の仮想 NBT に幅 2.5 を書いても当たり判定は防具立てのままだった。 |
| 右クリック | GameTest の視線操作と直接操作が成功し、同じ Script tick に `minecraft:interact` の定義イベントを取得した。イベントから得られたのは対象個体。プレイヤーと対象を返す before / after の通知は、試した条件で観測されなかった。 | 空の手での視線操作と、鉄のヘルメットを持った直接操作はどちらも失敗を返し、before / after の通知も観測されなかった。 |
| 左クリック | `beforeEvents.entityHurt`、`afterEvents.entityHitEntity` の順に同じ Script tick で発火した。前者でダメージをキャンセルしても攻撃者と対象を取得でき、体力 20 を維持した。 | `afterEvents.entityHitEntity` は同じ Script tick に攻撃者と対象を返した。体力 6 の個体が試験後も残った。防具立ての装備や破壊などの固有挙動は別途検証が要る。 |
| `response` | `swing: false` と `swing: true` を持つ定義を切り替え、右クリックでそれぞれの定義イベントに届いた。クライアントの振り・音と、左クリック時のフィードバックは未確認。 | 仮想 NBT のバイトとして保存できた。防具立てで Java のフィードバックを切り替える経路は未確認。 |
| セレクタと保存 | Java 種類を持つ PoC のホストからランタイムの型セレクタに渡すと `@e[type=interaction]` に相当する条件で選べた。BE の `execute as … at @s run testfor @s[…]` は実体型 `probe:interaction` で1件、`minecraft:interaction` で0件。再起動後も選択、拡張した判定、論理 UUID、寸法・応答、`attack` と削除済みの `interaction` を読み戻せた。 | 同じホスト契約で選べた。BE のチェーンは実体型 `minecraft:armor_stand` で1件、`minecraft:interaction` で0件。再起動後も選択と仮想 NBT を読み戻せた。 |

パック定義の固定寸法2組を検証した。実行時に任意の浮動小数点の組をそのまま投影できるか、またプレイヤーがクライアントから透明な個体を狙えるかは未確認。既知の寸法の組は変換時に定義を生成する候補とする。動的に決まる値の投影方法と限界を後続で測り、近似が残る場合は変換レポートに出す。

### API の根拠と tick

固定した `@minecraft/server` は `2.12.0-beta.1.26.66-stable`。行番号は同版の `node_modules/@minecraft/server/index.d.ts`。

| 経路 | 型定義の行 | 実測と制約 |
| --- | --- | --- |
| 右クリックの Script 通知 | before 26197、イベント 20324–20351。after 25877、イベント 20258–20286 | いずれも型は `player` と `target` を持つ。after は書き込みと同じコールバックでの通知の候補。before からの書き込みは早い段階のコールバックから分離する必要があり、代替の実行順は未確認。 |
| パック側の右クリック通知 | after 25503、イベント 8500–8521 | 対象の押下は観測できたが、イベントが公開する個体は定義イベントの対象。クリックしたプレイヤーを識別するには追加の証拠が要る。最寄りプレイヤーからの推測は誤帰属を起こし得る。 |
| 左クリックとダメージ | after 25568、イベント 12236–12250。hurt の before は 26125、イベント 12355–12374。hurt の after は 25576 | 試したカスタム個体では `entityHitEntity` での保存を攻撃と同じ Script tick に行えた。ダメージをキャンセルしても発火した。 |
| 時計と保存 | `system.currentTick` 23912、`world.getAbsoluteTime` 24992、`Entity.setDynamicProperty` 10946 | 試験は前者でコールバックの相対時点を測り、後者のワールド時刻をクリックの `long` として保持した。BE と JE の絶対値や、製品の tick 関数・ネイティブチェーンとの実行順は要照合。 |

GameTest の `interact`・`interactWithEntity` は固定版 `@minecraft/server-gametest` の `index.d.ts` 662、698 行、`attack`・`attackEntity` は 551、564 行。これらの操作がクライアントの入力経路と一致するかは未確認。

Java で Carpet の `use once`・`attack once` を使うと、`response:0b` と `1b` の双方で `interaction` と `attack` に操作した UUID の int 配列とワールド時刻の long が書かれた。tick 関数で最初に見えた時刻を保存し、`nbt=`、`if data`、`data remove` を通した。Carpet のクリックでは `player_interacted_with_entity` の進捗が付かなかった。固定 jar を `javap -c -p` で読んだ範囲では、Carpet の `EntityPlayerActionPack$ActionType$1.execute` は `Entity.interact` を直接呼ぶ。Java の `ServerGamePacketListenerImpl.handleInteract` は `ServerPlayer.interactOn` の成功後、同じハンドラ内で進捗トリガーを呼ぶ。通常クライアントの右クリックでは NBT 書き込みの直後、同じ tick に報酬から読めると推定する。通常のパケット経路は実機で未確認。

## 推奨

カスタム個体をビヘイビアーパックに生成し、型付きの初期値と実体型の対応を持たせる案を採る。寸法を投影でき、左クリックの攻撃者と対象をダメージなしで取得できた。右クリックは実クライアントで `playerInteractWithEntity` の発火、プレイヤーと対象、応答設定、手の情報を確認してから対応とする。右クリックの発火や帰属を確かめられない間は、変換レポートにその範囲を記録する。表示を持たない個体のクライアントでの選択にリソースパック側の定義が要るかも確認する。

- [#383 の共通案](display-entities.md#共通化の境界) に合わせる。Java 種類・論理 UUID・型付き初期値をそろえてから個体を公開し、復元時は元の UUID を引き継ぐ。実行時の召喚にも論理 ID を割り当てる。BE の個体 ID はホストで解決し、初期化を再試行しても同じ論理個体を重複させない。型付きコーデックと個体の動的プロパティを使う。初期化の再試行そのものは PoC の範囲外。
- `height` と `width` が現れたことだけで対象の種類を推定せず、実行時の Java 種類で投影先を選ぶ。interaction では当たり判定、表示エンティティでは表示へ渡す。パックで使う型と論理型の対応を持ち、`native` に渡すチェーンでは代替用の型への書き換えかランタイム内での対象解決が要る。防具立てを採る場合は通常の防具立てと識別するタグも要る。
- 右クリックでは `interaction` 全体を最新の `player`（UUID の符号付き int 配列4要素）と `timestamp`（long）で上書きし、その状態で #413 の `player_interacted_with_entity` に同じプレイヤー・対象を渡す。左クリックでは同じ形を独立した `attack` に書く。試験では左クリックを実イベントから書き込み、右クリックはプレイヤーが既知の入力を別に注入して、型付き照合・パス読み取り・削除と、進捗側の試験用受信口が同じ tick で書き込み済みの値を見ることを確かめた。実クライアントの帰属、#413 の評価と #461 の初期値は後続に残す。
