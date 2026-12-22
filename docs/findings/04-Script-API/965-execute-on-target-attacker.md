# `execute on target` と `on attacker` の実測（#965）

## 配布 ZIP 20 本の構造集計

2026-12-15 に `scripts/dump_commands.py` で配布 ZIP 20 本（ワールドと単体データパック）を読み、コマンドブロックと関数の計 117,839 行を調べた。先頭の `/` とマクロの `$` を許し、引用符・セレクタ・NBT の内部を除いて、`execute` の関係ステップを数えた。関数の実行者は、直接の呼び出し元と、同一作品内でさらに一段外側の呼び出し元を照合した。下表の行数は呼び出し回数を含まない。

| 関係 | コマンドブロック | 関数 | 合計 | 作品数 |
| --- | ---: | ---: | ---: | ---: |
| `on target` | 35 | 13（うちマクロ1） | 48 | 4 |
| `on attacker` | 0 | 7 | 7 | 1 |

`on target` の非マクロ 47 行・4 作品は #909 の件数と一致する。48 行中 38 行で、関係を読む前に `minecraft:interaction` を型で明示している。

| 作品 | 構造 |
| --- | --- |
| A | `on target` 35 行。タグ付き `interaction` を型で明示する 34 行と、タグだけで選ぶ 1 行。34 行が関数を呼び、残り 1 行は選ばれた実行者を後続の命令で参照する。 |
| B | `on target` 1 行。タグ付き `interaction` から関係を読み、後続の実行条件を経てエンティティを削除する。 |
| C | `on target` 3 行。関数呼び出し、predicate による戻り値の分岐、マクロによる実行者へのデータ書き込みが各 1 行。3 行を含む 2 関数の呼び出し経路に `interaction` NBT の判定がある。 |
| D | `on target` 9 行。型と `interaction` NBT を明示し関数を呼ぶ 3 行と、選ばれた実行者のスコアで分岐する 6 行。`on attacker` のうち 6 行を含む 5 関数で、直接の呼び出し元に `attack` NBT の判定があり、型を明示するものもある。残り 1 行の直接の呼び出し元は静的に特定できなかった。後続の用途にはスコア条件 3 行、スコアへの結果格納 1 行、ルート付与 1 行がある。 |

明示的に通常モブの攻撃対象や被弾元を指定する行は見つからなかった。型が行内で確定しない例は、タグ・呼び出し元の NBT 条件までを集計した。

## 一般の被弾元と AI の攻撃対象

[実サーバー PoC](../../../poc/execute-on-damage/execute-on-damage.servers.test.ts) は Java 26.3 と BDS 1.26.70.3（`@minecraft/server` 2.11.0、Beta APIs 無効）を使用した。

- Java のウシに攻撃者を指定してダメージを与えると、直後の `on attacker` で攻撃者のスコアを加算でき、反撃のダメージも攻撃者に入った。攻撃者を持たない落下ダメージ後も直前の相手を返した。次に矢と射手を指定したダメージを与えると、射手に切り替わった。120 tick 経過後に関係は解消した。
- BDS の `afterEvents.entityHurt` で `(hurtEntity.id → damagingEntity.id, system.currentTick)` を保存した。直接ダメージの 2 tick 後に ID を解決し、同じ相手にスコア加算と反撃ができた。落下ダメージでは `damagingEntity` が空だったため、キャッシュは前回の相手を保持した。別の攻撃者による直接ダメージで上書きされた。
- BDS で所有者を設定して実際に飛ばした矢が当たると、`damagingProjectile` と `damagingEntity` の両方が埋まり、後者は射手だった。キャッシュは 120 tick を越えて相手を保持した。PoC の 100 tick の期限を適用すると空になり、攻撃者を削除すると期限なしの問い合わせでも ID は解決できなくなった。この期限は PoC の設定値で、Java の境界 tick は測っていない。
- Java ではアイアンゴーレムがゾンビを選んだ時点で `on target` が成功し、ゾンビの体力は初期値のままだった。BDS の固定安定版の型定義と実機の `Entity` に `target` プロパティはなく、ダメージの観測だけでは初撃前の対象を取得できない。[既存の製品ワールド検証](601-stable-script-api.md) では、汎用の `on target` がレポートと実行時の診断に出ることも確認している。

## `interaction` のクリック関係

Java 26.3 の同じ PoC で `interaction` を右クリックすると `on target`、左クリックすると `on attacker` がそのプレイヤーを返した。右クリックだけでは `on attacker` は空で、左クリックしても右クリック記録を復元しなかった。`interaction` または `attack` フィールドを消すと対応する関係は空になった。

BE の製品パックは既に [クリックしたプレイヤーを仮想 NBT に記録する](../../../packages/runtime-host/src/interaction.ts)。[既存の実機テスト](../../../packages/runtime-host/src/interaction.servers.test.ts) では、クリックの種別ごとに Java と BDS でプレイヤー UUID が仮想 NBT に入ることを照合している。このテストの擬似プレイヤーは BDS 側で Beta APIs を使う。仮想 NBT からの関係解決と Beta APIs 無効でのクリック照合は [#1064 の実測](1064-interaction-click-relations.md) にある。
