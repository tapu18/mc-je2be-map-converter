# spectate（#1137）

Java 26.3 と BDS 1.26.70.3（`@minecraft/server` 2.11.0）で照合した。関数の行は [`datapack/spectate`](../../../scenarios/datapack/spectate.json)、コマンドブロックのチェーンは [`convert/spectate-chain`](../../../scenarios/convert/spectate-chain.json)。角度と位置は 0.1 の単位で比べた。

## Java の成否と結果値

成功の結果値はどれも 1、失敗は 0。プレイヤーの引数を省くと、実行者が観戦する。

| 形 | 結果 |
| --- | --- |
| 観戦するプレイヤーが `spectator` でない（サバイバル・クリエイティブ・アドベンチャー） | 失敗。引数なしの解除も失敗する |
| 自分自身を指定 | 失敗（ゲームモードによらない） |
| 実行者がプレイヤーでなく、プレイヤーの引数もない | 失敗 |
| 対象がいない | 失敗 |
| 対象が `marker` | 失敗（`Marker cannot be spectated`） |
| 防具立て・`block_display`・`text_display`・`interaction`・牛・ほかのプレイヤー | 成功（アイテムも、別に測った1回で成功） |
| 観戦中の対象をもう一度指定 | 成功 |
| 引数なし | 観戦していなくても成功 |

失敗した呼び出しは、それまでの観戦を変えない。

## Java の追従と解除

- 1回の呼び出しで追従が続く。プレイヤー本人の位置も対象の足元へ動く。位置は命令の直後、向きは次の tick に変わる。`data get entity <プレイヤー> Pos` で読める。
- 対象が別のディメンションにいれば、プレイヤーもそこへ移る。
- 解除した後、プレイヤーは最後の位置と向きに残る。元の場所には戻らない。

| きっかけ | 観戦 |
| --- | --- |
| 引数なしの `spectate` | 解除 |
| `gamemode` で別のモードにする | 解除（同じ tick に `spectator` へ戻しても戻らない） |
| `gamemode spectator`（同じモード） | 続く |
| プレイヤー自身への `tp` | 解除 |
| プレイヤー自身への `rotate` | 続く。次の tick に対象の向きへ戻る |
| 対象の消滅（`kill`。牛・防具立て・`block_display`） | 解除 |
| プレイヤーのスニーク（別に測った1回） | 解除 |

## BDS のカメラ

擬似プレイヤーに一時的なスクリプトで測った（1回）。

- `camera.setCamera("minecraft:free", {location, rotation})` はゲームモードによらず受け付ける。ヨーは 400・-200 も受け付けるが、ピッチは -90〜90 の外で例外になる。ないプリセットは `Invalid camera preset.` の例外。
- `camera.clear()` は、カメラを変えていないときも例外にならない。
- `getHeadLocation()` は、牛では体より 0.76 ブロック前を返す。防具立てとアイテムは真上。
- `tryTeleport` は `spectator` のプレイヤーをブロックの中や別のディメンションへも動かし、直後の `location` に反映した。

## 変換後の動作

- ランタイムが成否を判定し、ホスト（`packages/runtime-host/src/spectators.ts`）がプレイヤーとカメラを対象に合わせる。毎 tick のコマンドの後に更新するので、1回だけの呼び出しも毎 tick の呼び出しも同じ結果になる。
- カメラは対象の足元から目の高さだけ上に置く。動いたときと、止まっている間は 20 tick ごとに送る。カメラの呼び出しは [`spectators.servers.test.ts`](../../../packages/runtime-host/src/spectators.servers.test.ts) が確かめる。
- プレイヤーの `tp` と `gamemode` は、BE に委譲した命令の前後で位置とモードを比べて見つける。BE のコマンドブロックに残った `tp` は、前の tick に置いた場所から 8 ブロックを超えて離れたかで見つける。それより近い `tp` では外れず、対象の位置へ戻る（Java は外れる）。
- 目の高さは、防具立て（1.7775）と表示エンティティ（0）で Java と一致した。牛と、大きさが既定（1×1）の `interaction` は違う（#801）。2×3 の `interaction` は 0.1 の単位で一致した。
- 観戦の状態は保存しない。

## BDS での照合

- **CI**：2つのシナリオと `spectators.servers.test.ts` は GameTest の擬似プレイヤーを使うため、Beta APIs を有効にする。3回連続で通った。既知差分は上の目の高さ2件だけ。
- **Beta APIs 無効**：[client.ts](../../../poc/spectate/client.ts) が接続クライアント2人（bedrock-protocol 3.62.0）を参加させ、`datapack/spectate` を流す。成否・結果値・位置はすべて一致した。カメラの指示は29件届き、うち6件が解除だった（[結果](../../../poc/spectate/results.client.json)）。
- 接続クライアントでは、追従を始めた直後や対象が向きを変えた直後に、プレイヤーの向き（`Rotation`）が1つ前の値で読めることがあった。同じ手順の3回で、6件・1件・6件。位置とカメラには影響しない。クライアントが移動に応答するまで古い向きを送り続けるため、と推定する。
- 実際の画面の見え方、動きの滑らかさ、スニークの入力は確かめていない（#901）。

接続クライアントの照合は CI では流さない。再現する場合は、リポジトリ直下でサーバー・対応表・パックを準備してから実行する。

```sh
probe_dir=$(mktemp -d)
npm install --prefix "$probe_dir" --ignore-scripts bedrock-protocol@3.62.0
NODE_PATH="$probe_dir/node_modules" node poc/spectate/client.ts
```
