### execute-extra と entity NBT 読み取りの BDS 照合（#584）

`scenarios/datapack/execute-extra` と `scenarios/datapack/entity-nbt-read` を `bedrockRuntime: "actions"` にして、変換後のランタイムを BDS 1.26.60 で動かし、Java 26.3 の記録と比べた。根拠は `packages/bridge/src/scenario/scenarios.servers.test.ts`（`JE2BE_SCENARIO_IDS='["datapack/execute-extra","datapack/entity-nbt-read"]'`）で、#584 の PR で3回続けて通った。残る差分は各シナリオの `knownDiffs` に、受け持ちの Issue と一緒に書いた。

#### ブリッジと BDS ホストで直したもの

- **storage の int 配列が `[]` になっていた。** BE の観測は、ランタイムの storage を `JSON.stringify` でログに出す。int 配列（`Int32Array`）は添字のオブジェクトになり、`nbtToPlain` で `[]` に読まれた。`data modify storage … set from entity … UUID` は BE でも `[1, 2, 3, 4]` を書いていた（スコアの `#uuid_size`・`#uuid3` は修正前から一致した）。long は `bigint` で、`JSON.stringify` が例外を出す。観測の replacer で配列と文字列に直した（`packages/bridge/src/scenario/load-tick.ts`）
- **保存済みの防具立ての pitch が変わっていた。** `Rotation:[45.5f,-30.25f]` の防具立ては、再配置後に BE で pitch が -20.25 になった（yaw の 45.5 は一致）。`data merge` などで書いた pitch は動的プロパティに保持して毎 tick 戻していたが、再配置（`restore.ts`）ではしていなかった。再配置でも保持すると -30.25 で一致した

#### 残る差分（`knownDiffs`）

- **読み込み範囲の外への召喚**：`execute positioned -1.2 -59.3 8.7 align …` は X=-2 に marker を召喚する。Java は `forceload add -16 0` で読み込むが、BE は X/Z=0..63 だけを読み込むため、`align_*` の値が書かれない。BE 側の操作だけ X を 1.8 にすると、`align_xyz_rotation`・`align_xz_rotation` が一致し、位置は X の分だけ違った（範囲が原因であることの確認）。#728
- **`positioned over`**：4 種のハイトマップとも、ランタイムが未対応として失敗する。#683
- **`rotated as` の位置**：Java の RCON の実行元は (0, -60, 0)、ランタイムの既定の実行元は (0, 0, 0) だった。#800 で一致した（[実測](../28-データパックだけで動く仕掛けのランタイム照合-361/800-function-source.md)）
- **`facing entity`**：Java の yaw は `-45.000003814697266`（float）、ランタイムは `-45`。`eyes` の pitch は Java -17.4438、BE -16.5290。水平距離 5.657 から逆算すると、目の高さは Java 約 1.7775、BE（`getHeadLocation`）約 1.679（推定）。#801
- **`Motion`**：保存済みの防具立て（`NoGravity:1b`、`Motion:[0.25d,0.5d,-0.125d]`）の `Motion` は BE で `[0, 0, 0]`。#802
- **向きの精度**：保存済みの marker（`Rotation:[33.3f,12.7f]`）は BE で `[33.30000305175781, 12.699996948242188]` になり、10 倍の読み取りが 332 でなく 333 になる。防具立ての 45.5・-30.25 は一致した。#803
  - この pitch は marker が読み込み範囲の外（z=-0.5）にいたときの値。範囲内では 0 になる（[#728 の実測](../04-Script-API/728-marker-pitch-outside-loaded-area.md)）

#### 一致したもの

`execute-extra` のスコア（`if blocks`・`if loaded`・`if dimension` の成功数）、`facing entity` の位置、`rotated as` の向き、`positioned as` の位置と向き。`entity-nbt-read` の `Pos`（倍率・負の添字・要素数）、防具立ての `Rotation`、`UUID`（要素数・添字・storage へのコピー）、marker の `Pos[1]`・`Motion`・`UUID`、`execute as … @s`、`execute store result storage … double`。
