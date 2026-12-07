# ワールドの版と異なる pack.mcmeta のパックの読み込み（#629）

Java 26.3 / 1.21 / 1.20.6 の実サーバーで、新規ワールドに次の4パックを置き、`initial-enabled-packs` で全部を有効にして起動した。各パックには `function/` と `functions/` の両方に、全版で有効なコマンド（`data modify storage …`）、1.20.5 以降だけ有効なアイテムコンポーネント（`give @a[tag=…] stone[minecraft:max_stack_size=2]`）、1.20.5 より前だけ有効なアイテム NBT（`give @a[tag=…] stone{a:1b}`）の関数を置き、`function` の実行可否と読み込みエラーのログを記録した。

- 根拠: [`packages/bridge/src/pack-format-world-version.servers.test.ts`](../../../packages/bridge/src/pack-format-world-version.servers.test.ts)、記録 [`pack-format-world-version.java.json`](../../../packages/bridge/src/pack-format-world-version.java.json)。同じテストで、変換器（`collectDatapacks`）が全パックをワールドの版の文法で読み、Java が読み込んだ関数と同じ集合を同梱することを確かめている。3回連続で成功
- パック: `wide`（`pack_format: 121, min_format: [107, 1], max_format: [999]`、#432 の 26.3 作品と同じ形）、`old1`（`pack_format: 1`）、`old10`（`pack_format: 10`）、`own`（ワールドの版の形式、対照）

## 結果

3版とも同じ傾向だった。

| 確かめたこと | Java 26.3 | Java 1.21 | Java 1.20.6 |
| --- | --- | --- | --- |
| `datapack list enabled` に4パックとも並ぶ | はい | はい | はい |
| 読み込まれる関数ディレクトリ | `function/` だけ（4パックとも） | `function/` だけ（4パックとも） | `functions/` だけ（4パックとも） |
| アイテムコンポーネントの関数 | 読み込まれる | 読み込まれる | 読み込まれる |
| アイテム NBT の関数 | `Failed to load function`（4パックとも） | 同左 | 同左 |
| `Error reading pack metadata` や incompatible のログ | なし | なし | なし |

- パックの `pack_format` や範囲がワールドの版を含まなくても（`old1`・`old10`、1.21・1.20.6 での `wide`）、有効な一覧に入ったパックは読み込まれる。関数ディレクトリ名とコマンド文法はワールドの版で決まり、`pack.mcmeta` の宣言は使われない。
- `pack_format: 10`（1.19.x の形式）でも 1.21 以降のワールドでは `functions/` が読まれない。逆に 1.20.6 のワールドでは `function/` が読まれない。

## 変換器の扱い

`collectDatapacks` はワールドの DataVersion で全パックの文法を選ぶ。`pack.mcmeta` の範囲は DataVersion がないワールドの場合だけ使う。ワールドの DataVersion に文法がない場合は、パックの範囲で代用せず `unavailable` を診断する。

配布マップ 19 本での変化（原本は読むだけで変更していない）：

| 作品 | 版 | 変更前の同梱関数 | 変更後 |
| --- | --- | --- | --- |
| map-14 | 26.3（`wide` と同じ形のパック） | 0 / 268（`ambiguous`） | 267（残る1関数は SNBT の構文誤りによる `command parse failed`） |
| map-13 | 1.20.6（`pack_format: 1` と `41` の併用） | 1,302 | 5,693 |
| map-19 | 1.21（`pack_format: 10/15/16/48` の併用） | 262 | 361 |

## 測っていないこと

- 有効一覧に入っていないパックが新規ワールドで自動的に有効になるかは、`initial-enabled-packs` で明示したため測っていない。変換器は level.dat の有効一覧だけを読む。
- 1.20.4 以前のワールドは測っていない（対象の3作品は 1.20.6 以降）。
