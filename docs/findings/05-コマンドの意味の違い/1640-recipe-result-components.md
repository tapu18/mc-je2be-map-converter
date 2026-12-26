# 結果にコンポーネントが付いたレシピ（#1640）

Java 26.3・1.20.5 と BDS 1.26.71.1、安定版 `@minecraft/server` 2.11.0 での実測（2026-12-27）。

- 比較テスト：[recipe-results.servers.test.ts](../../../packages/runtime-host/src/recipe-results.servers.test.ts)、[シナリオ定義](../../../packages/bridge/src/scenario/runtime-host/recipe-results.ts)、[Java の正解データ](../../../packages/runtime-host/src/recipe-results.java.json)
- 接続クライアントでの照合：[results-client.ts](../../../poc/recipe-crafted/results-client.ts)、[結果](../../../poc/recipe-crafted/results.components.json)
- 「使い捨て」は、テストに残していない測定

BE のレシピは結果にコンポーネントを付けられない（[#1023](1023-custom-crafting-recipes.md)）。素の結果で BE のレシピを出し、[#1633 のクラフトの検知](../04-Script-API/1633-recipe-crafted.md)で作ったことを知り、ランタイムがコンポーネントを付ける。

## 結果

`custom_data` の目印が付いた品の数、品の総数、`recipe_crafted` の達成回数を、毎 tick の関数（`clear … 0`）で数えた。Java と BE で一致した。

| 操作 | 比較テスト | 接続クライアント |
| --- | --- | --- |
| 作業台で結果を取り、持ち物に置く | 一致 | 一致 |
| 持ち物の 2×2 | 流さない | 一致 |
| シフトクリックで2回ぶん（2個ずつ、計4個） | 一致 | 一致 |
| 結果を画面の外に投げ、拾う | 一致 | 一致 |
| 素の同じ品を持っているときのシフトクリック | 一致（素と目印付きに分かれる） | 一致 |
| バニラと材料も品も同じレシピ | 一致 | 一致。クライアントがどちらのレシピの番号を送っても同じ |
| `dolimitedcrafting` が有効で、パックのレシピだけを解放 | 流さない | 作れて、目印が付く |
| 材料を含む別のレシピで、素の同じ品を作る | 一致（付かない） | 一致 |
| レシピ本 | 流さない | 目印が付く |
| 結果をカーソルに持ったまま画面だけ閉じ、後で置く | 流さない | 目印が付く |

比較テストは CI でも流れる。BDS では、擬似プレイヤーの持ち物をスクリプトで変えて、クライアントの操作で見えた変化をまねる。通常の統合版クライアントの画面では確かめていない。

## 分かったこと

| 事実 | 根拠 |
| --- | --- |
| カーソルの品は、スクリプトから読むことと消すことだけができ、書けない。付けるのは、枠に置くか投げた後になる | 型定義（`PlayerCursorInventoryComponent`）。カーソルにある間は数えられないことは `cursor_waits` |
| クライアントが画面を閉じる要求だけを送ると、品は BDS のカーソルに残る | `close_with_cursor` |
| カーソルが空になった次の tick に、枠の変化の通知が届くことがある | 使い捨ての tick ごとの記録。1 tick 余分に待つ前は `close_with_cursor` がときどき失敗し、待つようにした後は続けて 10 回通った |
| Java 26.3 で材料が同じレシピは、ID のパス、名前空間の順で先のものが選ばれる | 使い捨て。鉄の防具とダイヤの道具 9 種 × ID の形 6 通りの 54 組をクラフターで作り、すべて一致。`demo:iron_sword` がバニラより先になることは比較テスト |
| Java 1.20.5 では、ID のハッシュ値による順（大きさ 2048 の表）で選ばれる | 使い捨て。同じ 54 組で一致。クラフターを使うため `update_1_21` を有効にした |

## 変換での扱い

実装は `packages/converter/src/recipes.ts` と `packages/runtime-host/src/recipe-results.ts`。

- 結果の値は、ルートテーブルの `set_components` と同じ処理で読む。付けられないコンポーネントや除去（`!`）があるレシピは、変換せず要対応 `DP_RECIPE_UNSUPPORTED` にする。
- 変換したレシピには、注意 `DP_RECIPE_RESULT` を出す。
- バニラと、材料・配置・品・個数がすべて同じで、コンポーネントだけが違うレシピは変換する。BE では、どちらのレシピで作っても常にパックの結果にする。
- 同じ品を作る別のレシピがあり、材料の種類も同じで配置や数だけが違うものは、見分けられないので変換しない。種類が違えば、格子にある品をすべて使うレシピを選ぶ。

## 差と限界

- クラフターで作った品には付かない。Java では付く。
- 付くのは、枠に置いた後の tick。カーソルにある間は素の品。
- バニラと同じ材料のレシピは、Java では版と ID によってバニラの側が選ばれることがある。BE ではその場合も目印が付く。
- 検知の限界（[#1633](../04-Script-API/1633-recipe-crafted.md#差と限界)）は、ここにも当てはまる。

## 許諾作品

脱出10秒前（はちみつ、CC0、JE 1.20.5）の変換では、`DP_RECIPE_UNSUPPORTED` 9 件と `DP_RECIPE_UNCONVERTED` 11 件が 0 件になり、レシピ 9 個すべてを変換した。9 個ともバニラと材料も品も同じ。Java 1.20.5 では、このうち 3 個（鉄のレギンス、ダイヤの斧、ダイヤのつるはし）でバニラが選ばれた（クラフターでの使い捨ての測定）。ステージを通して遊ぶ確認はしていない。

## 再現

```sh
probe_dir=$(mktemp -d)
npm install --prefix "$probe_dir" --ignore-scripts bedrock-protocol@3.62.0
NODE_PATH="$probe_dir/node_modules" node poc/recipe-crafted/results-client.ts # 操作名を付けると、その操作だけを流す（結果は書かない）
```
