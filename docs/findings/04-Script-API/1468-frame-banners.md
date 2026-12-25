# 額縁の旗（#1468）

Java 26.3、BDS 1.26.71.1、`@minecraft/server` 2.11.0（安定版の範囲）、Chunker 1.22.1 で 2026-12-25 に測った。

- **旗の形**：[banner.servers.test.ts](../../../poc/item-frame/banner.servers.test.ts) と[結果](../../../poc/item-frame/results.banner.json)
- **書き込みと読み取り**：シナリオ [`datapack/frame-banner-write`](../../../scenarios/datapack/frame-banner-write.json)（Java 26.3 の形）と [`convert/legacy-frame-banner`](../../../scenarios/convert/legacy-frame-banner.json)（1.20.4 の旧形式）

実クライアントでの見え方は測っていない。

## BDS に保存される額縁の旗

構造物で置いた額縁の `Item` を、BDS が保存したデータから読んだ。

| 確かめたもの | 結果 |
| --- | --- |
| 種類 | 全色が `minecraft:banner` |
| 色 | `Damage` に残る。16 色とも、Java の染料の番号を `n` として `15 - n`（白 15、黒 0） |
| 柄 | `tag.Patterns` に `{Color, Pattern}` の順番のまま残る。1.20.4 の 41 種を重ねた 1 本と、`flw`・`gus` の 1 本。`Color` も `15 - n` |

## スクリプトから見える旗

- `new ItemStack("minecraft:banner")` は黒。`minecraft:white_banner` などの ID は無効で、例外になる。
- 色は `localizationKey` で見分けられる（`item.banner.white.name` など）。薄灰色は `silver`、空色は `lightBlue`。
- `set_data` を付けたルートテーブルを `LootTableManager.generateLootFromTable` で引くと、16 色とも作れる。
- 額縁のブロックの `getItemStack(1, true)` が返す旗も、色は `localizationKey` でわかる。

## 旧形式の `tag` の変換

`DataVersion` 3700 の構造物に入れた旗を、Java 26.3 が読み込んだ結果。

| 1.20.4 の `tag` | 26.3 のコンポーネント |
| --- | --- |
| `BlockEntityTag.Patterns` | `banner_patterns`。柄のコードは 41 種とも ID に対応する。BE のコードは旧形式と同じ（Chunker の出力） |
| 知らないコード、`Pattern` のない層 | その層だけ消える |
| `Color` がない、99、-1 | `white` |
| 空の `Patterns` | コンポーネントは付かない |
| `HideFlags:32` | 柄があれば `tooltip_display:{hidden_components:["minecraft:banner_patterns"]}`。なければ何も付かない |
| `HideFlags` の 2・4・8・16・128 | 何も付かない |
| `HideFlags` の 1・64 | `enchantments`・`dyed_color` を隠す指定が付き、64 では `dyed_color` も付く。変換器は対応しない |

## 書き込みと読み取り

どちらのシナリオも、BE の結果が Java の記録と一致した。色だけ・柄だけの変更、別の額縁からの写し、落下アイテム、容器、再起動の後の `Item` 全体を含む。ブロックに出る柄は、シナリオでは比べていない。

## 説明に隠すデータの 1 行の長さ

積み重なるアイテムの説明に入れるデータ（[#966](966-stackable-item-data.md)）が 1 行に収まらないと、書き込みが `Lore line length, Value: 1014` で失敗していた。柄を 6 層重ねた旗がこれに当たる。

BDS は、渡した行を（既に `rawtext` で包んであっても）もう一度 `{"rawtext":[…]}` で包み、改行を足した JSON の長さで数える。包んだ後の長さで行を分けるように直すと、`datapack/frame-banner-write` の 6 層の旗が書き込め、`Item` 全体の読み取りも Java と一致した。長さの計算は [lore-data.test.ts](../../../packages/core/src/features/item/lore-data.test.ts) で確かめる。
