# データパックの JSON の 1.20〜1.20.4 の差（#1669）

2026-12-26、公式サーバー 1.20・1.20.1・1.20.2・1.20.3・1.20.4 に同じ自作パックを入れ、読み込みの成否と結果を比べた。

- 根拠: [`versioned-grammar-datapack-json.servers.test.ts`](../../../packages/bridge/src/versioned-grammar-datapack-json.servers.test.ts)、入力 [`cases.ts`](../../../packages/bridge/src/datapack-json-1-20/cases.ts)・[`packs.ts`](../../../packages/bridge/src/datapack-json-1-20/packs.ts)、記録 [`java.json`](../../../packages/bridge/src/datapack-json-1-20/java.json)
- 「今の変換器」の列は、2026-12-26 の main（`b6630b9a`）の読み取り関数（`readPredicate`・`readLootTable`・`convertRecipes`・`readAdvancementDefinition`・`readRegistryTag`・`applyOverlays`）に、同じ入力を版 1.20.1 として渡した結果。1.20〜1.20.3 はまだ変換の対象ではなく、ワールドごとの変換では確かめていない

## 版の境目

| 比べた版 | 結果 |
| --- | --- |
| 1.20 と 1.20.1 | 全項目が一致 |
| 1.20.1 と 1.20.2 | predicate・ルートテーブル・アイテム修飾・レシピの値の検査と、`overlays` が変わる |
| 1.20.2 と 1.20.3 | `grass` の改名、テキストの検査、進捗の値の検査が変わる |
| 1.20.3 と 1.20.4 | 全項目が一致 |

JSON の読み取りが厳しくなる境目は 1.20.3 だけではなく、predicate とルートテーブルでは 1.20.2 だった。

## バニラのデータパック

サーバー本体の `data/minecraft` のファイルを隣の版どうしで比べた（`worldgen` は対象外）。

| 境目 | 形の差 |
| --- | --- |
| 1.20 → 1.20.1 | なし（進捗 1 件の `requirements` の並びだけ） |
| 1.20.1 → 1.20.2 | 空の `conditions` の省略、`trim_pattern` に `decal` が増える、game event の `entity_roar` などが `entity_action` などになる、`flowers` タグに 2 種類が増える |
| 1.20.2 → 1.20.3 | 進捗とレシピの既定値（`announce_to_chat`・`frame`・`hidden`・`show_toast`・`sends_telemetry_event`・`show_notification`）の省略、`grass` → `short_grass`、`skeletons` タグなどの中身 |
| 1.20.3 → 1.20.4 | なし |

1.20.1 の進捗・ルートテーブル・レシピ・タグの 3,949 ファイルを 1.20.4 に上書きして入れると、読み込まれなかったのは `grass` を使うルートテーブル 3 件と、`grass` か改名された game event を使うタグ、それらを参照するタグだけだった。バニラと同じ書き方の JSON は、`grass` と game event を除いて 1.20.4 と同じ形で読める。

`registries.json` のルート関連の種類は、1.20.2 で関数 `minecraft:sequence` が増えただけで、消えたものはない。

## 差の一覧

### 1.20.2 → 1.20.3

| 形 | 1.20〜1.20.2 | 1.20.3・1.20.4 | 今の変換器 | 扱い |
| --- | --- | --- | --- | --- |
| predicate・ルートテーブル・レシピ・進捗・ブロックタグの `minecraft:grass` | 読む | 読み込まない | 対応する BE の ID がないとして使えない（報告あり） | #1680 |
| `set_name`・`set_lore` の `"color": "nocolor"` | 色なしの文字 | 読み込まない | 不正な色を持ったまま読む | #1667 |
| `set_name` の `"bold": "true"` | 太字 | 読み込まない | 文字列 `"true"` のまま読む | #1667 |
| `set_name` の数値（`5`） | 文字 `5` | 読み込まない | 整数のまま読む | #1667 |
| `set_name`・`set_lore` の保存される JSON | `{"text":"x"}` | `"x"`（`text` だけのとき） | 表示は同じ。文字列の比較だけに影響 | 直さない |
| 進捗の `display` の不正な色・`"bold": "true"`・数値の題名・`"hidden": "true"` | 読む | 読み込まない | 読む（`display` は見ない） | 直さない |
| 進捗の `requirements: []` | 読む | 読み込まない | 定義を捨てて報告する | #1682 |
| 進捗の `sends_telemetry_event`、`damage.blocked` の文字列 | 読む | 読み込まない | 前者は読む。後者はトリガーを未対応として報告する | 直さない |
| 進捗の `conditions: null`・`display: null`、`icon` の `data`、`placed_block` の `block` | 読み込まない | 読む | 読む | #1685 |

### 1.20.1 → 1.20.2

| 形 | 1.20・1.20.1 | 1.20.2〜1.20.4 | 今の変換器 | 扱い |
| --- | --- | --- | --- | --- |
| `pack.mcmeta` の `overlays` | 無視し、パック直下だけを読む | `formats` で選んで重ねる | 1.20.1 でも重ねる（**報告なし**） | #1681 |
| `state` の数値・真偽値（`"moisture": 7`） | 文字列と同じ | 読み込まない | 未対応として報告 | #1682 |
| `flags` の `"true"` | `true` | 読み込まない | 未対応として報告 | #1682 |
| `flags` の `1` | `false` | `true` | 未対応として報告 | #1682 |
| `entity_scores` の `"3"` | `3` | 読み込まない | 未対応として報告 | #1682 |
| `type_specific: {}` | 条件なし | 読み込まない | 未対応として報告 | #1682 |
| `set_count` の `"add": "true"` | 加算する | 加算しない | 加算しない（**報告なし**） | #1682 |
| `team` の数値、`smokey`・`raining` の文字列 | 読む | 読み込まない | `team`・`smokey`・`weather_check` 自体が未対応 | 直さない |
| 知らない液体、不正な次元の ID | 条件なし | 読み込まない | 未対応として報告 | 直さない |
| predicate の `nbt` の `{ActiveEffects:[{Id:1}]}` | 一致する | 一致しない | 1.20.1 では 1.20.2 の形に直して読む（#1669 の時点では未対応として報告） | #1668 で対応 |
| predicate の `nbt` の `{active_effects:[{id:"minecraft:speed"}]}` | 一致しない | 一致する | 1.20.1 では成り立たない条件にする（#1669 の時点では読んでいた） | #1668 で対応 |
| `set_stew_effect` が付ける NBT | `Effects`（`EffectId`・`EffectDuration`） | `effects`（`id`・`duration`） | 修飾子が未対応 | #1668 |
| 入れ子の配列の predicate・修飾子、`minecraft:sequence` | 読み込まない | 読む | 配列の predicate は読む。`sequence` は適用しない（報告あり） | #1685 |
| `"bonus_rolls": "0"`、`conditions: null` | 読み込まない | 読む | 前者は読む | #1685 |
| `set_stew_effect` に同じエフェクトを 2 回書く | 読む | 読み込まない | 修飾子が未対応 | 直さない |
| レシピの `group` の数値、`show_notification` の文字列 | 読む | 読み込まない | 見ない | 直さない |
| レシピの結果の `data`、`cookingtime` の文字列 | 読み込まない | 読む | どちらも報告して変換しない | 直さない |

### 読み込み全体が止まる形

次のファイルが 1 つあると、`/reload` が失敗する（起動時なら `Failed to load datapacks` でサーバーが止まる）。

| 形 | 1.20・1.20.1 | 1.20.2 | 1.20.3・1.20.4 |
| --- | --- | --- | --- |
| `bonus_rolls: null`、材料の `"tag": "#…"` | 止まる | 止まらない | 止まらない |
| `copy_nbt` の不正なパス・知らない `source`、同じエンチャントを 2 回書いた `set_enchantments` | 止まらない | 止まる | 止まる |
| `set_name` の空の配列 | 止まらない | 止まる | 止まらない（ファイルだけ読み込まない） |
| 空白だけの `pattern` | 止まる | 止まる | 止まる |

## `pack.mcmeta`

`pack_format: 15` のパックに同じ関数を 2〜3 通り置き、どれが動くかを見た。

| 形 | 1.20・1.20.1 | 1.20.2 | 1.20.3・1.20.4 |
| --- | --- | --- | --- |
| `supported_formats` の配列・オブジェクト・数値 | 無視 | 読む | 読む |
| `overlays` の `formats` がその版を含む | 無視 | 重ねる | 重ねる |
| `formats: 26` | 無視 | 重ねない（この版は 18） | 重ねる |
| 範囲に入る overlay が 2 つ | 無視 | 後に書いた方が勝つ | 後に書いた方が勝つ |
| `supported_formats` が不正・上下が逆・`pack_format` を含まない | 無視 | overlay は重ねる | overlay は重ねる |
| overlay の `formats` がない、`directory` が不正、`overlays` が配列 | 無視 | 重ねない | 重ねない |
| `min_format`・`max_format` だけの overlay | 無視 | 重ねない | 重ねない |

- どの形でもパック自体は読み込まれ、パック直下の関数は動いた。`initial-enabled-packs` で有効にした場合の結果で、自動で有効になるかは測っていない
- `min_format` だけの overlay を、変換器は 1.20.4 でも重ねる（#1683）

## 5 つの版で同じだった、変換器との差

- ブロックタグのコメント・`"replace": "false"`・`"replace": null` を Java は読み、変換器は読めない。関数タグのコメントと `"replace": "false"` も同じ（#1684）
- 知らない ID や欠けた項目でファイルごと読み込まれない形を、変換器が有効な定義として読むものがある（#1685）

## 測っていないこと

- 進捗の達成と、レシピで作れる物。サーバーにプレイヤーがいないため、読み込みの成否だけを比べた
- `worldgen`・次元・ダメージ種別・チャット種別・防具飾りの JSON、アイテムタグの細かい形
- `cases.ts` にない形。差がないことは、載せた形についてだけ言える
