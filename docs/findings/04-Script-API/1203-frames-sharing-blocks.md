# レバー・看板と同じブロックにある額縁（#1203）

Java 26.3、BDS 1.26.70.3 で 2026-12-21 に測った。構造物は自作の合成データ。根拠は [template-frames.servers.test.ts](../../../packages/runtime-host/src/template-frames.servers.test.ts)。Java の記録と、変換後のワールドを BDS で動かした結果を比べる。試験用プレイヤーを使うため、BDS のテスト用コピーだけ Beta APIs を有効にした。

BE の額縁はブロックなので、レバーや看板と同じ位置には置けない（[#1196](1196-load-structure-frames.md)）。このブロックを残し、額縁の中のアイテムを `je2be:item_display` で見せる。

## 実サーバーで確かめたこと

構造物は #1196 の部屋に、`map-03` と同じ形の 2 個を足したもの。レバーと同じブロックに `gold_block` の額縁、横向きの看板と同じブロックに `emerald_block` の額縁を持つ。

| 項目 | Java | BDS |
| --- | --- | --- |
| 4 回転×3 反転の位置・アイテム・タグ | 額縁 2 個ずつ | 表示エンティティ 2 個ずつで一致。90°・270° と反転の組み合わせだけは、Java の額縁がブロックの反対側に寄り、BE は支えの面に残る（#1196 と同じ差） |
| `ignoreEntities: 1b` | 0 個 | 0 個 |
| `kill @e[dx=…,tag=frame]`（BDS では map-03 と同じ `execute positioned … align xyz run` を付ける） | 0 個になる | 0 個になる |
| `kill` の後に同じ部屋を読み込む | 2 個 | 2 個 |
| `kill` の後に空気の部屋を読み込む | 0 個 | 0 個 |
| `kill` なしで空気の部屋を読み込む | 2 個残る | 2 個残る |
| `kill` なしで同じ部屋を読み込む | 4 個（重複する） | 2 個（同じ位置の古い個体を置き換える。額縁ブロックと同じ扱い） |
| 落ちたアイテム | 0 個 | 0 個 |

BDS ではほかに次を確かめた。

- 試験用プレイヤーがレバーを 2 回使うと、`open_bit` が入って戻る。看板を使うと `playerInteractWithBlock` が看板で届く。
- レバーと看板へ向けたレイはブロックに当たり、表示エンティティには当たらない（当たり判定が 0×0 のため）。
- 開発中の版のテストで、BDS の再起動の前後に位置・モデル・タグが変わらないことも 1 回確かめた（実行時間の枠のため常設のテストには含めない。`item_display` の再起動は `display-model.servers.test.ts` が確かめる）。

## 見せ方

- 位置とタグは Java の額縁と同じにする。モデルは支えの面に沿う板で、幅と高さは 12/16、厚さは 2/16。表裏が同じなので、向きと上下の傾きに左右されない。
- Java は額縁の中のブロックを小さな立方体で描く（未確認）。レバーの台座に隠れないよう、額縁と同じ幅の板にした。
- 描くのは、表示エンティティのモデルがあるアイテムだけ。`gold_block` と `emerald_block` のモデルを足した。テクスチャのパスは、Mojang の公式サンプル（`bedrock-samples` の `resource_pack/textures/terrain_texture.json`、2026-12-21 の main）で確認した。
- モデルのないアイテム、空の額縁、床・天井の平面のアイテム、同じ面の 2 個目は `LOAD_CONTENTS_UNSUPPORTED` に出す。表示した額縁は `LOAD_CONTENTS_APPROXIMATED` に出す。枠は出ず、`type=item_frame` では選べず、プレイヤーは中身を取れない。

## 実際のマップ

`map-03` を変換器の解析（`analyzeWorldConversion`）にかけた（手元）。浴室のレバーの位置の `gold_block` と、ガレージの看板の位置の `emerald_block` は表示エンティティになり、`LOAD_CONTENTS_UNSUPPORTED` から消えた。残る 15 個は要対応のまま（空の額縁 6 個、`stonecutter` 4 個、`quartz_pillar` 3 個、`white_shulker_box` 1 個、`redstone_lamp` 1 個）。

## 測っていないこと

- 実クライアントでの板の見た目と、板越しのレバー・看板の操作
- `map-03` を BDS で動かしたときの部屋の切り替え
