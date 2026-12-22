# コマンドで置くブロックエンティティと `data … block`（#483）

対象はコマンドの実行で初めて置かれる内容と、実行中の読み書き。段階1では [代表マップの区画1](../representative-map.md#ギミックと観測)で、合図の後に置かれた看板の行と書見台の本を読める必要がある。段階1の実装は看板 #494 と書見台 #495。その他は段階2 #179 で追跡する。**容器の `Items` は #889 で実装した**（[実測](../findings/04-Script-API/889-container-nbt.md)）。飾り壺の `item`、容器の `lock`、`LootTable` で使える手段は #1006 で[実測した](../findings/04-Script-API/1006-pot-lock-loot-table.md)。`lock` は #1031 で[実装した](../findings/04-Script-API/1031-container-lock.md)。以下の容器の行は実装前の調査。

## 配置時の NBT

BE の `setblock` 単体で指定できるのはブロック ID・状態・配置モードまで。配置できることと、読める文・取り出せる品・実行できるコマンドまで再現できることを分けて判定する。対応表と配置モードの照合は #387。型定義の行番号は固定 `@minecraft/server` **2.12.0-beta.1.26.66-stable** の `index.d.ts`。型定義から選んだ手段は未確認で、挙動の実測先を各行に示す。 [BE の setblock 仕様](https://learn.microsoft.com/en-us/minecraft/creator/commands/commands/setblock?view=minecraft-bedrock-stable)

| 型 | BE での手段 | 根拠と実測先 |
| --- | --- | --- |
| 看板の文 | **Script API**。配置成功後に面ごとに書く。 | `Block.getComponent` 4317、`BlockSignComponent.getRawText` 6680、`getText` 6693、`setText(RawMessage \| string, side?)` 6725、`SignSide` 2834。色とワックスは 6743・6752。#494 で面、行・改行、置き換え失敗時の挙動を実測。クリックや Java のリッチテキストは同じ型で渡せると仮定せず、#347 の対応範囲と照合する。 |
| 書見台の本 | **静的な構造を配置、実測済み**。Java 26.3 の `setblock` に含まれる本を1ブロックの構造に変換する。 | BDS 1.26.66.1 でページ本文・順序・初期ページ・向きを照合した。定義と制約は下記。 |
| 容器の中身（チェスト・樽・シュルカーボックス・かまど） | **Script API**。種類ごとのスロットへ書く。単純なスタックでは `replaceitem block` も候補。 | `BlockInventoryComponent.container` 5853、`Container.getItem` 7822・`setItem` 7910。チェストの例は 5830–5840。かまどは `BlockRecipeProcessingComponent` 6333、`getInputItem` 6361、`getOutputItem` 6391、`setInputItem` 6409 も候補。#179 で種類別の API の有無、スロット番号の対応、出力・燃焼時間・処理進捗、アイテム成分の損失を実測。かまどの入力口から処理状態全体を設定できるとは判断しない。 [BE の replaceitem 仕様](https://learn.microsoft.com/en-us/minecraft/creator/commands/commands/replaceitem?view=minecraft-bedrock-stable) |
| 構造ブロックの設定 | **構造操作で代替する候補、実測待ち**。保存・読込が目的なら `structure save/load`、保存・読込用 API を検討する。 | `StructureManager.createFromWorld` 23703・`place` 23794。範囲や回転など API で指定できる値と、その位置に置いた構造ブロックの設定・起動・保存範囲を再現することは別。構造ブロックの設定を書き換える部品は `BlockComponentTypes` 49 に見当たらない。#179 で静的構造への封入や用途ごとの代替を実測。 [BE の structure 仕様](https://learn.microsoft.com/en-us/minecraft/creator/commands/commands/structure?view=minecraft-bedrock-stable) |
| コマンドブロックの内容 | **構造アセット**。静的に変換できるコマンドと設定を持つブロックを構造として置く。 | [既存 PoC](../../poc/mcstructure-version/version.servers.test.ts) と [実測記録](../findings/06-ブロック-座標/01-ブロック-座標.md#ブロック座標) で自前の `.mcstructure` に入れたコマンドブロックが動いた。コマンド文字列を設定する部品は `BlockComponentTypes` 49 に見当たらない。#179 でコーパスに必要な実行条件・向き・チェーンの成否を照合する。実行時に任意の文字列を書き込む手段は未確認。 |

容器は区画1の報酬経路に使わず、構造ブロックとコマンド設置のコマンドブロックも代表マップの必須経路にない。配置時の内容ごとの判定はこの表で追跡する。台帳の `setblock … block<minecraft:block_state>` のキーは配置モードを区別する。看板や書見台の NBT はその引数に入るため、同じキーの通常配置の判定を維持する。

## 看板の対応範囲（#494）

コマンドブロックとデータパックの静的な `setblock` が対象。立て看板・壁看板・吊り看板は対応表で引ける状態を使う。配置モードは既定の `replace`、`keep`、`destroy`。水没、`strict`、実行時にマクロで組み立てる看板 NBT は対象外。

- `front_text.messages` と `back_text.messages` は面ごとの4行を保持する。1.21.4 までの形式は JSON テキストを格納した文字列、1.21.5 以降は SNBT テキスト成分を読む。旧 `Text1`〜`Text4` の JSON テキストは前面の4行に対応する。これは Java 1.20 より前の形式で、現行のワールド入力対象は 1.20.4 以降。旧形式の対応は単体テストで確認した。
- 静的な文字列と `text`、`extra`、配列を扱う。空行とテキスト内の改行は保存し、各面の入力は512文字まで。静的な書式は既存の § コード変換を使う。翻訳、スコア、セレクタ、キーバインド、NBT 参照、オブジェクトは面と行番号を添えて診断する。クリックやホバー、既定以外の染色、発光、フィルタ用の文は、警告を出して省く。ワックス状態は反映する。
- 配置に失敗した場合は面を更新しない。同じブロック状態で置き直すときは、両面の文とワックスを比較して内容だけの変更を扱う。BE が保存する各面は一つの文字列なので、Java の成分構造や、行区切りと成分内の改行の区別は保持しない。
- クライアントでの表示幅、折り返し、両面の見え方、書式の差は #421 で確認する。

## 実行中の読み書きと条件

| 型 | BE での手段 | 根拠と実測先 |
| --- | --- | --- |
| `data get block` と `data modify … from/string/compute block` | **種類別の Script API で読む。** 実状態を読める値を Java 形式に対応づけ、別途保持した仮想値がある場合はランタイムで合成する。 | 看板・容器の読み取り口は上表。任意の実 NBT を取得する口は `Block.getComponent` 4317 と部品一覧 49 に見当たらない。#179 で全体・子パス・読み取り元の失敗を照合する。 |
| `data merge/modify/remove block` | **種類別の Script API で書く。** ゲームが観測する実状態に作用する値は種類ごとに変換する。後続のランタイムだけが観測する値には仮想値の候補がある。 | `BlockDynamicPropertiesComponent` 5383・`set` 5426 はパック専用の値を保持する口。`BlockEntityStorageComponent` 5459 はブロックに付随する Mob エンティティの保存用。任意の実 NBT を直接変更する手段は固定 API の範囲では **不可**。#179 で仮想値の所有者と寿命（同じ座標での置換・破壊・再読込）、値がない場合の成否と部分更新を実測する。 |
| `execute if\|unless data block` | **ランタイム条件**。種類別の読み取りと NBT パス評価を使い、位置や対象が読めない場合の成否も照合する。 | BDS **1.26.66.1** の [既存実測](../../poc/execute-conditions/results.json) で `execute if data block` は `data` の位置で構文エラー。既存ランタイムの条件は storage を読む。#179 で実測待ち。#470 のブロック ID・状態とチャンク読み込み判定を利用できるか確認する。 |

汎用の `data … block` は区画1の必須経路に含まれない。#179 では仮想値で再現できる条件と、ゲームが観測する実状態が必要な操作を先に分ける。裏付けのない値には理由付きの診断が必要になる。

## 集計と担当の照合

#483 起票時の PM 集計は main `8e39a6d`、中規模11本のうち9本・280行。配布マップを読み取り専用で使う方法は [代表マップの集計](../representative-map.md#根拠と再現手順)を参照。コマンドは `scripts/dump_commands.py` で非公開の一時ファイルへ抽出し、同じ版の `tools/coverage-corpus.ts` と同じ手順で `corpusContext` と `staticCommandCoverage` を行ごとに呼び、終端の配置・データ操作と `execute` のデータ条件を拾う。看板は5本・100行、書見台は6本・24行で、これらが区画1の実装を切る根拠になった。PM の判定付き件数と代表マップ文書の文字列ベースの件数は集計範囲が異なる。PM の集計はこの調査では再実行していない。

台帳の **210 行**は頻度ではなく Java 26.3 の文法形の件数。変更前の `compatibility.jsonl` を JSONL として読み、`family == "command"` かつ `issue == 112` の中から、`data get/merge/modify/remove block` を対象にしている形（130行）と、`data modify entity/storage … from/string/compute block` を読み取り元にする形（80行）を抜き出す。各形は [上書き](../compatibility-verdicts.jsonl)で #179 を指定する。対象ブロックや NBT パス全体で成立する手段は実測待ちのため、210行の `uninvestigated` は維持する。既存の条件2行は `runtime` の計画を維持し、ブロックエンティティ側の担当を #179 に付ける。


### コマンドで置く書見台（#495）

Java 26.3 の `has_book=true`・非通電の書見台と、コンポーネント形式の `written_book` 1冊を変換する。ページは静的な文字列で、1〜50ページ、各256文字まで。フィルター付きや装飾付きのテキスト、マクロ、ほかの入力版、`destroy`・`strict` は対象外。指定のない `Page` は0とする。

変換時に1ブロックの `.mcstructure` を作り、ランタイムで Java の実行位置から座標を求めて配置する。書き込み可能なフェーズで対象を確認し、`keep` は空気のときにだけ置く。同じ向き・本文・タイトル・著者の既存の本は維持する。Script API で現在のページと世代を取得できないため、その2項目だけを変更する再配置は扱わない。任意の本の更新は #179、クライアントでの開き方・表示は #421 で追跡する。
