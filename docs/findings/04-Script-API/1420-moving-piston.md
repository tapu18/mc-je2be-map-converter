# 動いているピストンが見せる値（#1420）

Java 1.20.4・1.21.4・1.21.5・26.2・26.3、BDS 1.26.71.1。6方向のピストンと粘着ピストン、スライムで横に付いたブロック、短い動力など 20 通りを並べ、毎 tick の値を記録した。Java は tick 関数、BDS はスクリプトの `runInterval` から読んだ。

根拠は [`poc/moving-piston/`](../../../poc/moving-piston/) の `results.*.json`。測り直しは `node poc/moving-piston/record.ts`。

## 動き始めてからの tick

動力を入れた tick を 0 とする。値は tick の始めに見えたもの。

| 押されたブロックの行き先 | Java | BDS |
| --- | --- | --- |
| 動く前 | 0 | 0〜2 |
| `progress:0.0f` | 1 | —（読める値がない） |
| `progress:0.5f` | 2 | —（同上） |
| `moving_piston`／`moving_block` に見える | 1・2 | 3・4 |
| 止まったブロックに見える | 3 から | 5 から |

- 動いて見えるのは、どちらも 2 tick。元の位置からブロックが消える tick と、行き先に現れる tick は同じ
- 引き戻しも 2 tick。BDS は動力を切ってから 3 tick 後に始まった
- BE の `pistonActivate` は、動き始めた tick に届くが、その tick の `runInterval` より後になる

## Java の保存値

| 値 | 結果 |
| --- | --- |
| `blockState` | 26.2 まで `{Name, Properties}`。26.3 は、状態のないブロックがただの文字列、あるものが `{id, properties}` |
| `block_state` | どの版にもない。これを調べる `if` は成立せず、`unless` は成立する |
| `facing` | ピストンの向き（下 0、上 1、北 2、南 3、西 4、東 5）。引き戻しでも変わらない。1.21.4 まで int、1.21.5 から byte。NBT の条件は型も比べるので、26.3 で `facing:5` は成立しない |
| `extending` | 押し出しが `1b`、引き戻しが `0b` |
| `source` | 運ばれるブロックは `0b`、ピストンの頭と本体は `1b` |

Java では、伸びる途中の頭の位置と、縮む途中の本体の位置も `moving_piston` になる。BDS では、頭の位置は `piston_arm_collision`（粘着は `sticky_piston_arm_collision`）、縮む途中の頭の位置は運ばれるブロックがなければ空気、本体はピストンのまま。

## BDS で読めるもの

- ピストンの部品：動いている 2 tick の間、`state` が `Expanding`／`Retracting`、`isMoving` が true。`getAttachedBlocksLocations()` は、動くブロックの**元の位置**を返す。スライムで付いたブロックも入る。止まっている間は空
- `moving_block` から種類は読めない。`getItemStack`・タグ・`Structure.getBlockPermutation` のどれも、運んでいるブロックを返さない

## 種類を同じ tick のうちに判定する方法

`testforblocks` は、`moving_block` が運ぶブロック・伸縮の向き・ピストンの座標まで比べる。

- 構造物で置くと、ピストンの座標は置いた位置に合わせてずれる。`clone` ではずれない
- そこで、動いているブロックの複製と、種類のわかっている `moving_block` の構造物を、ピストンの座標がそろう 2 か所に置いて比べる。両方をその tick のうちに空気へ戻す
- 8 種類（鉄・金・石・ガラス・赤いカーペット・スライム・向きの違う原木 2 つ）の押し出しと引き戻しで、どれも自分の基準だけに一致した
- 置いたままにすると、構造物の複製は次の tick に元のブロックになる
