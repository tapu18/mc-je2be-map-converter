# 独自クラフトの生成物と解放状態（#1023）

BDS 1.26.70.3。配布マップとは別に作ったレシピを `recipes/` に入れ、生成物とプレイヤー別の解放状態を測った。根拠は [crafting-recipes.servers.test.ts](../../../poc/crafting-recipes/crafting-recipes.servers.test.ts)。

## クラフターの生成物（実測）

ベータ実験を無効にし、チェストに出た生成物を `@minecraft/server` 2.11.0 の `ItemStack` で読んだ。レシピの `format_version` は `1.21.0`、タグは `crafting_table`、解放アイテムは岩盤。プレイヤーがいない状態で `doLimitedCrafting true` にしても、クラフターは下表の一致する材料から出力した。

| 自作レシピと操作 | チェストの結果 |
| --- | --- |
| 不定形。材料1種から金のシャベル | 金のシャベル1個 |
| 定形。材料2種を横に隣接させ、金のシャベルの `result` に `name`、`components` 内の `item_name`、`custom_data`、`can_place_on`、`can_destroy` を指定 | 金のシャベル1個。個体名、動的プロパティ、設置・破壊の制限リストは空 |
| 同じ定形で、2つの材料の間に空きスロットを置く | 出力なし |
| 不定形。材料2種を書いた順と逆に入れ、`items/` で定義した食品の ID を `result.item` に指定 | 指定した独自 ID のアイテム2個。食料コンポーネントあり |

正の対照として、`replaceitem` で同じ金のシャベルに黒曜石の設置・破壊リストを付けると、同じ観測処理から両リストを読めた。空の結果は、観測処理ではなくレシピの指定経路の差を示す。動的プロパティが空という結果は、このモジュールが読めるプロパティについての観測。実クライアントでの表示名、見た目、独自食品を食べたときの動作は計測範囲外。

Microsoft Learn の定形・不定形レシピの仕様も、`result` のプロパティを `item`、`count`、旧式の `data` としている。別 ID の食品ではアイテム型そのものが変わるため、元のバニラ ID を見る処理との比較が別に要る。[定形の仕様](https://learn.microsoft.com/en-us/minecraft/creator/reference/content/recipereference/examples/recipedefinitions/recipe_shaped)・[不定形の仕様](https://learn.microsoft.com/en-us/minecraft/creator/reference/content/recipereference/examples/recipedefinitions/recipe_shapeless)

## 独自 ID の解放と剥奪（実測）

擬似プレイヤー2名のワールドで `doLimitedCrafting true` と `recipesUnlock false` の設定コマンドが成功した。2名に材料を渡した後、上記3レシピそれぞれについて次の結果になった。擬似プレイヤーの作成にだけ GameTest のベータ環境を使い、解放状態の変更は BE のコマンドで行った。

| コマンドの順序 | `successCount` |
| --- | ---: |
| 最初に全員から剥奪 | 0 |
| 1人目に解放 | 1 |
| 全員に解放（変わるのは2人目だけ） | 1 |
| 同じ解放を再実行 | 0 |
| 全員から剥奪 | 2 |
| 同じ剥奪を再実行 | 0 |
| 未定義 ID を全員に解放 | 0 |

状態の変わった人数を返す点で [#896](896-recipe.md) の Java / BE の比較と一致した。測ったのはコマンド上の解放状態と、プレイヤーのいないクラフターの出力。プレイヤーが作業台 UI で未解放・解放済み・剥奪後に出力を取れるかは実測していない。

## 作業台の差し替えに使える API（型定義）

固定の `@minecraft/server/index.d.ts` 2.11.0 で、`GameRules.doLimitedCrafting` は解放したレシピにプレイヤーのクラフトを制限する設定と記載されている。レシピ別の解放状態を読む API、クラフトを捕捉・取り消すイベント、作業台の入力枠や結果枠を操作する API は公開されていない。`WorldAfterEvents.playerInventoryItemChange` の `PlayerInventoryItemChangeAfterEvent` は、プレイヤー、インベントリ種別、スロット、変更前後のスタックだけを返し、クラフトか拾得かなどの変更原因やレシピ ID は持たない。固定の `@minecraft/server-gametest` の `SimulatedPlayer` にも、作業台の結果取得を行うメソッドはない。
