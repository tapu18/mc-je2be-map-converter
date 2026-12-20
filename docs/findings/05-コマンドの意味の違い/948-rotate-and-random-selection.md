# rotate と、sort=random・facing entity eyes の tp・tag・tellraw（#948）

Java 26.3 と BDS 1.26.70.3 で照合した。関数の行は [`datapack/rotate`](../../../scenarios/datapack/rotate.json) と [`datapack/selector-random`](../../../scenarios/datapack/selector-random.json)、コマンドブロックのチェーンは [`convert/rotate-chain`](../../../scenarios/convert/rotate-chain.json)。どれも3回連続で一致した（`datapack/rotate` は下の既知差分4件を除く）。角度は 0.1 度、位置は 0.1 ブロックの単位で比べた。

## Java の `rotate`

| 確かめたこと | 結果 |
| --- | --- |
| 結果値 | 1。対象や向く相手がいなければ 0 で失敗し、向きは変わらない |
| 相対の角度（`~15 ~-30`） | 対象の向きではなく、実行元の向きから数える |
| 範囲外の角度 | ピッチは -90〜90 に収める。ヨーは `400`・`-200` のまま保存する |
| `facing <位置>`・`facing entity` | 実行元の位置ではなく、回す対象の足元から見た向きになる。`execute anchored eyes` の中では対象の目から見る |
| `facing entity` の既定 | `feet` と同じ |

BE に `rotate` はない（[#359 の実測](../27-地形とコマンドのブロック状態の対応差-111/20-random-team-bossbar-damage-rotate-forceload-recipe-ride-spectate-の-BE-の受け皿-359.md)）。ランタイムが向きを計算し、防具立てのピッチを保持する既存の経路で書く。防具立て・牛・marker・表示エンティティ・プレイヤーで、書いた直後の向きが一致した。

## `tp … facing entity`

`eyes` と、`nbt=` などのセレクタを持つ形は、ランタイムが角度を求めて `tp @s ~ ~ ~ <ヨー> <ピッチ>` を1体ずつ委譲する。Java は移動した後の位置から向く。向く相手が同じ命令で動く対象に含まれる場合（`tp @e[tag=mover] … facing entity @e[tag=m1,limit=1] eyes`）も、両版の向きと位置が一致した。

## `sort=random` と `@r`

- BE のセレクタで無作為に選べるのは `@r` だけ。`tag`・`tp`・`kill`・`tellraw` の `sort=random,limit=N` はランタイムが選ぶ。選ばれた数、結果値、`limit` が候補より多い場合、0 体の失敗が一致した。どれが選ばれるかは比べていない。
- 製品のホストに並べ替えがなかったため、ランタイムが選ぶ `@r`・`sort=random`（`execute as @r` など）は失敗していた。ホストに `shuffle` を加え、`execute as @r`・`if entity @r`・`execute as @e[…,sort=random,limit=2]` の数が一致した。

## BDS のプレイヤーの向き

試験用プレイヤーに一時的なスクリプトで測った（1回）。

- `tryTeleport`・`teleport` に `keepVelocity: true` を渡すと `keepVelocity is not supported for player teleportation` の例外になる。渡さなければ向きが変わる。
- `setRotation`、`tp @s ~ ~ ~ <ヨー> <ピッチ>` も直後の `getRotation()` に反映した。どの方法でも 5 tick 後のピッチは 0 だった（ヨーは保つ）。実クライアントでの見え方は確かめていない。
- `tp` の直後の速度は 0 になった（直前は上向き 0.51）。`rotate` はプレイヤーにだけ `tryTeleport` を使うので、BE では動いているプレイヤーの速度が失われる。

## 目の高さ

`getHeadLocation()` から求めた防具立ての目の高さは 1.679 で、`facing entity … eyes` のピッチが Java と 0.2〜1.0 度違った。1.7775 を使うと一致した。ほかの種類は #801。

## 残る差分

- BE の mob と marker の代わりのエンティティは、書かれたピッチを 5 tick 後までに 0 へ戻す（#604、#603）。防具立てと表示エンティティは保つ。
- BE の牛のヨーは、`rotate` で 33.0 度を書いた 5 tick 後に 45.3・90.4・33.0 度だった（同じ内容の3回。Java は3回とも 33.0）。`NoAI` を再現できない（[#381](../37-名前-タグ-火-接地とフラグの仮想-NBT-381/01-名前-タグ-火-接地とフラグの仮想-NBT-381.md)）ため、牛が自分で向きを変えると推定する。実行ごとに揺れるので、シナリオでは書いた直後だけを比べる。
- 防具立てに `rotate` でピッチを付けた後、BE に委譲した `tp <対象> <位置> <向き>` を実行すると、ヨーは変わるがピッチは `rotate` の値に戻る（#603）。ランタイムが展開する `tp` では起きない。
- `data get entity … Rotation[0]` は、Java では `rotate` に書いた 400 や -200 を返し、BE では 40 や 160 を返す。向きは同じ。シナリオでは比べていない。

## コーパス

ローカルの配布マップ 20 本・117,839 行の `coverage:corpus`（2026-12-20）で、`rotate` と、`tp`・`tag`・`tellraw` の残りの形は 137 行・8 本から 39 行になった。残りは `team=` 14 行（#758）、額縁を動かす `tp` 20 行（BE の額縁はエンティティでない）、`keybind` を含む `tellraw` 5 行（BE の rawtext にない）。変換レポートは行ごとに理由を出す。
