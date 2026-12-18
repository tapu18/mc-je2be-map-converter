# `interaction` のクリックから `execute on target`・`on attacker` を解決する（#1064）

2026-12-19 に Java 26.3 と BDS 1.26.70.3（`@minecraft/server` 2.11.0）で測った。入力は自作で、[手順と関数・コマンドブロック](../../../poc/interaction-relations/world.ts) は Java と BDS で共通。

## 照合した手順

プレイヤー A・B が1体の `interaction` を順にクリックし、そのたびに変換前後の関数とコマンドブロックを1回ずつ動かして、どのプレイヤーのスコアが増えたかを比べた。表は Java の[記録](../../../poc/interaction-relations/results.java.json)。

| 手順 | `on target` | `on attacker` |
| --- | --- | --- |
| クリックなし | なし | なし |
| A が右クリック | A | なし |
| A が左クリック | A | A |
| B が右クリック | B | A |
| B が左クリック | B | B |
| `interaction` の記録を削除 | なし | B |
| B がもう一度右クリック | B | B |
| B がネザーへ移動 | なし | なし |
| B が戻る | B | B |
| B が退出 | なし | なし |
| B が再参加 | B | B |

- 右クリックと左クリックの記録は別々に上書きされる。対象のプレイヤーが `interaction` と同じディメンションにいる間だけ選ばれ、記録は離れている間も残る。
- 実行者だけが変わり、`at @s` や `positioned` で決めた実行位置は保たれる。
- 関数では、型を呼び出し元だけが決める形（`execute as @e[type=interaction] run function …`）と、`if data entity @s interaction` で決まる形を含む。コマンドブロックでは、型を明示した `on target`・`on attacker` と、タグだけで選ぶ `on target` を含む。
- Java では、別に測った1回で、スペクテイターも選ばれ、`attack.player` をプレイヤー以外の UUID に書き換えると空になった。この2つは BDS と比べていない。プレイヤーの死亡中も比べていない。

## BDS での照合

- **Beta APIs 無効**：[client.ts](../../../poc/interaction-relations/client.ts) が、変換したワールドに接続クライアント2人（bedrock-protocol 3.62.0、NetherNet のローカル接続）を参加させ、クリックのパケットを送る。全11手順が Java の記録と一致した（[結果](../../../poc/interaction-relations/results.client.json)）。ログに有効な実験は出ず、保存後の `level.dat` の `gametest` も 0 だった。再参加では、クライアントが同じ端末 ID（`SelfSignedId` など）を名乗る必要があった。bedrock-protocol の既定は接続ごとに乱数で、その場合は再参加したプレイヤーを選ばなかった
- **CI**：[relations.servers.test.ts](../../../poc/interaction-relations/relations.servers.test.ts) は GameTest の擬似プレイヤーで同じ手順を流す。擬似プレイヤーの右クリックは `playerInteractWithEntity` を起こさない（[#491 の実測](491-interaction-runtime.md)）ため、製品がイベントから呼ぶ処理を直接呼ぶ。左クリックは実際の攻撃。擬似プレイヤーの再参加は別のプレイヤーになるため、再参加の手順は含まない。

接続クライアントの照合は CI では流さない。再現する場合は、リポジトリ直下でサーバー・対応表・パックを準備してから実行する。

```sh
probe_dir=$(mktemp -d)
npm install --prefix "$probe_dir" --ignore-scripts bedrock-protocol@3.62.0
NODE_PATH="$probe_dir/node_modules" node poc/interaction-relations/client.ts
```

## 変換レポート

実行者が `interaction` と確定しない行は、動く可能性があっても要対応として報告する。上のワールドでは、タグだけで選ぶコマンドブロックの1件だけが報告され、その行も実行時には正しいプレイヤーを選んだ。モブが実行者になった行は、[既存の比較テスト](../../../packages/runtime-host/src/execute-on.servers.test.ts) のとおり BDS で失敗し、コンソールに理由が出る。
