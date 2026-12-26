# 進捗の `recipe_crafted` とクラフトの検知（#1633）

Java 26.3 と BDS 1.26.71.1、安定版 `@minecraft/server` 2.11.0 での実測。

- 比較テスト：[recipe-crafted.servers.test.ts](../../../packages/runtime-host/src/recipe-crafted.servers.test.ts)、[シナリオ定義](../../../packages/bridge/src/scenario/runtime-host/recipe-crafted.ts)、[Java の正解データ](../../../packages/runtime-host/src/recipe-crafted.java.json)
- 接続クライアントでの照合：[client.ts](../../../poc/recipe-crafted/client.ts)、[結果](../../../poc/recipe-crafted/results.client.json)
- BDS の通知の記録：[observe-client.ts](../../../poc/recipe-crafted/observe-client.ts)

Carpet の偽プレイヤーと GameTest の擬似プレイヤーは、クラフトの格子を操作できない。Java はリポジトリの最小のクライアント（[java-client.ts](../../../packages/bridge/src/java-client.ts)）、BDS は bedrock-protocol 3.62.0 で操作した。

## Java の観測

| 操作 | `recipe_crafted` |
| --- | --- |
| 作業台・持ち物の 2×2 で結果をクリック | 1回ごとに達成 |
| シフトクリックで2回ぶんをまとめて作る | 2回達成 |
| 結果を画面の外に投げる | 達成 |
| 材料を並べて閉じる、`give`、拾う | 達成しない |
| クラフターの出力を拾う | 達成しない。近くのプレイヤーの `crafter_recipe_crafted` が達成する |
| かまどから取り出す | そのレシピで達成する |

- 26.3 の条件は `recipes`（ID か、ID の配列）で、必須。`recipe_id` だけの定義は読み込みに失敗する。
- `ingredients` の条件は、1つの材料が1つの条件だけを満たす。オークの板材2枚の棒は、オークの条件2つに一致し、3つには一致しない。
- 材料の個数は、取り出す前にマスにあった数を見る。2枚ずつ並べて2回作ると、`count` が2以上の条件は1回目だけ一致した。

## BDS の観測

クラフトを知らせる通知はない。画面を開いている間の、次の変化から分かる。

| 操作 | 届いたもの（同じ行は同じ tick） |
| --- | --- |
| 材料を格子に置く | `playerInventoryItemChange`（減る） |
| 結果をカーソルに取る | 通知なし。`cursor_inventory` の値が変わる |
| シフトクリックで2回ぶん | 結果の枠が1回で 8 本増える |
| レシピ本 | 結果が増える通知が先、材料が減る通知が後 |
| 結果を画面の外に投げる | `entityItemDrop` だけ |
| 拾う | `entityItemPickup` と、枠が増える通知 |

- 作業台は `blockContainerOpened`・`blockContainerClosed`、2×2 は `entityContainerOpened`・`entityContainerClosed` が、開閉を知らせる。
- 開く通知が、同じ tick の枠の変化より後に届くことがある。閉じる通知の後に届く変化もある。
- カーソルから持ち物へ移すと、カーソルの変化と枠の通知が別の tick になることがある。格子に材料が残っていると、戻った品を2回目のクラフトと取り違えたため、先に消えた品が戻ったとみなす。
- `entityItemDrop` の `items` は、`map` では読めるが、`for...of` では `TypeError: value is not iterable` になった。実装は `forEach` で読む。
- バニラのレシピの ID は Java と違うことがある（作業台は `minecraft:WorkBench_recipeId`）。

## 実装

実装は [crafting.ts（中核）](../../../packages/core/src/features/advancement/crafting.ts) と [crafting.ts（ホスト）](../../../packages/runtime-host/src/crafting.ts)。

- 画面を開いている間、持ち物とカーソルから消えた品を「格子にある」とみなす。出どころのない品が増え、格子にある品で払えるレシピがあれば、そのレシピで作ったと判定する。
- 変換器が、条件に書かれたレシピの材料と結果を、BE のアイテム ID で定義に入れる。レシピは ID でなく材料と結果で見分ける。
- 拾った品と、ランタイムのコマンドが渡した品は除く。
- `recipe_crafted` の基準がないワールドでは、変化を記録しない。

## 差と限界

- 達成は、作った次の tick の処理になる。
- 材料の `count` の条件、かまど・鍛冶台・石切台、定形・不定形以外のクラフト、変換しなかったレシピは、自動達成しない。変換レポートに `DP_ADVANCEMENT_TRIGGER` で理由を出す。
- 結果が同じレシピの材料が同時に格子へ出入りすると、後に置いた品で見分ける。取り違える場合があり得る（推定）。
- コマンドブロックなど、ランタイムを通らない BE のコマンドが、材料を並べている人に結果と同じ品を渡すと、作ったと数える（推定）。
- 実クライアントの画面操作では確かめていない。接続クライアントは、同じ要求のパケットを自分で組み立てている。

## 再現

比較テストは CI でも流れる。BDS では、作業台を開いた擬似プレイヤーの持ち物を、記録した通知と同じ順にスクリプトで変える。2×2・カーソル・レシピ本・画面の外への投げ捨ては、接続クライアントの照合だけが通る。CI では流さない。

```sh
probe_dir=$(mktemp -d)
npm install --prefix "$probe_dir" --ignore-scripts bedrock-protocol@3.62.0
NODE_PATH="$probe_dir/node_modules" node poc/recipe-crafted/client.ts # 操作名を付けると、その操作だけを流す（結果は書かない）
NODE_PATH="$probe_dir/node_modules" node poc/recipe-crafted/observe-client.ts
```
