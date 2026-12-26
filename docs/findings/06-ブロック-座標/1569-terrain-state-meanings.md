# 地形変換と対応表で食い違うブロックの状態の意味（#1569）

BDS 1.26.71.1、`@minecraft/server` 2.11.0、Java 26.3、Chunker 1.22.1（`BEDROCK_R26_70`）で 2026-12-26 に測った。根拠は [terrain-states.servers.test.ts](../../../poc/terrain-states/terrain-states.servers.test.ts) と [results.json](../../../poc/terrain-states/results.json)。Java との照合は `scenarios/convert/terrain-states`。

地形の値は [#111 の手順](../27-地形とコマンドのブロック状態の対応差-111/01-地形とコマンドのブロック状態の対応差-111.md)で全 35,723 状態を変換して読んだ。置いた結果の比較は、Java（Carpet の偽プレイヤー）と BDS（GameTest の試験プレイヤー）に同じ位置と向きから置かせた。

## 測った結果と、合わせる先

| ブロック | BDS での意味 | 対応表 | Chunker | 直し方 |
| --- | --- | --- | --- | --- |
| ホッパーの `toggle_bit` | 信号があると `true` になり、アイテムを運ばない | 逆 | 合う | 対応表を直す |
| 小さなドリップリーフの向き | 同じ向きで置くと Java の `facing` と同じ。骨粉で育てた大きなドリップリーフも同じ向き | 90 度違う（上下とも） | 合う | 対応表を直す |
| crafter の上向き 4 方向 | 同じ向きで置くと Java と反対の名前（Java `up_south` と BE `up_north`）。下向き 4 方向は同じ名前 | 反対 | 合う | 対応表を直す |
| 吊り看板 | 下の表 | 向きを表さない状態まで値を決める | 同左 | 向きを表す状態だけを比べる |
| 鐘の `toggle_bit` | 信号が来るたびに反転し、信号がなくなっても戻らない | `powered` | 常に `false` | 受けている信号（`Block.getRedstonePower`）で読む |
| つる類の茎の齢 | 自然に伸びた茎には、先端だったときの齢が残る。値はどれにもなる | 0 | 25 | 比べない。地形は 0 にする |

### 吊り看板

| 付き方 | 向きを表す状態 | BE のプレイヤーが置いたときの、ほかの状態 |
| --- | --- | --- |
| 壁付き（`hanging=false`） | `facing_direction` | `attached_bit=false`、`ground_sign_direction=0` |
| 天井、`attached=false` | `facing_direction`（2・3・4・5 が Java の `rotation` 8・0・4・12） | `ground_sign_direction=0` |
| 天井、`attached=true` | `ground_sign_direction`（Java の `rotation` と同じ） | `facing_direction=0` |

変換した地形の `attached=false` は、`ground_sign_direction` に Java の `rotation` が残る。そこで `rotation` 4・8・12 は `ground_sign_direction` が 0 でも読む。試験プレイヤーの体の向きは頭より最大 45 度遅れ、`attached=false` の看板は体の向きで決まるので、歩かせて向きをそろえてから置いた。

### つる類の茎

コンブ、ねじれツタ、しだれツタ、洞窟のツタで、先端を切ってから `randomTickSpeed` 1000 で 300 tick 待った。

- 茎の齢が 25（Chunker の値）だと、切った後も 25 のままで、4 種とも伸びない
- 茎の齢を 0 にすると、BE が齢を選び直し、また伸びる。Java も、残った茎が先端に変わって伸びる
- 実の付いた洞窟のツタは、先端を切ると、BE では茎の ID（`cave_vines_body_with_berries`）のまま残る。Java では先端（`cave_vines`）になる

先端か茎かは齢でも ID でも決まらないため、伸びる方向の隣に同じつるが続くかで読む。`fill … replace` と `clone … filtered` の条件は隣を見られないので、先端と茎の両方を対象にし、変換レポートに警告を出す。

## キノコのブロック

`red_mushroom_block` は、面の組み合わせ 28 通りで Chunker と対応表の値が違う。茶色のキノコと同じく Chunker の値に合わせた。`mushroom_stem` は 15 通りで違い、対応表の値にすると「面なし」を条件で読めるようになるので、地形を対応表に合わせた。

Java の 64 通りは BE では赤と茶が 11 通り、柄が 3 通り（0・10・15）になる。同じ値になる面の組み合わせどうしは、条件で区別できない。

## BE に残らないもの

| ブロック | 理由 |
| --- | --- |
| `test_block`・`test_instance_block` | 対応するブロックが対応表になく（`minecraft:unknown`）、Chunker も空気にする |
| `moving_piston` | Chunker が空気にする（12 状態すべて） |
| 信号のない `bell[powered=true]` | BE の鐘に信号の有無が残らない。信号がなければ `powered=false` と読む |

## 照合

`convert/terrain-states` は、変換した地形、コマンドで置いた後、つるを切り鐘の信号を変えた後の状態を、ID と状態の条件で読む（スコア 386 件）。Java の記録との差は、直す前が 106 件、直した後は 0 件（3 回）。直す前は、コマンドで置いたホッパーと鐘も違っていた。

直した後の全 35,723 状態を逆引きすると、元の Java の状態が候補に入らないのは、上の表の 17 状態（`moving_piston` 12、`test_block` 4、`test_instance_block` 1）と、`short=false` とみなすピストンの頭 12 状態だけになった。
