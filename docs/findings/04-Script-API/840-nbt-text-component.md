# テキストの `nbt` 成分の表示（#840）

Java の `tellraw`・`title` が `nbt` 成分（storage・entity・block）をどう表示するかを版ごとに記録し、ランタイムが BE へ出す rawtext と比べた。BDS は 1.26.66.1。

| 比較 | 根拠 | Java の記録 |
| --- | --- | --- |
| Java 26.3 のクライアントが受信した成分と、BDS で委譲した命令 | `packages/runtime-host/src/text-nbt.servers.test.ts` | `text-nbt.java.json` |
| Java 1.20.6・1.21.4・1.21.11・26.1 の表示と、中核が作る rawtext（Node） | `packages/runtime-host/src/text-nbt-versions.data.test.ts` | `text-nbt-versions.java.json`（`text-nbt-versions.servers.test.ts` で記録） |

どちらも、隣り合う同じ書式の文字をまとめた「文字と、色・書式」の列で比べる。BDS 側で見たのは委譲した命令と successCount であり、実クライアントの描画は見ていない。版別の記録は、RCON だけで取れるように `text_display` の `text` を使った。

## 版による違い

測った版だけを書く。1.20.6 と 1.21.4 の結果は、全ケースで同じだった。

| 項目 | 1.20.6・1.21.4 | 1.21.11 | 26.1・26.3 |
| --- | --- | --- | --- |
| 文字列の値 `plain` | `plain` | `plain` | `"plain"`（引用符は色なし、中身は緑） |
| 数値 `1b` | `1b` | `1b` | `1b`（`1` は金、`b` は赤） |
| compound | `{a:"x",b:1}` | 同じ | `{a: "x", b: 1}`（キーは水色） |
| compound のキーの順 | キーの文字順 | 同じ | 文字順ではない（Java の `HashMap` の順として計算すると一致する） |
| `1a`・`+1`・`true` のようなキー | そのまま | 引用符を付ける | 引用符を付ける |
| 128 を超える配列、65 段以上の入れ子 | 全部出す | 全部出す | 途中から `<...>`（灰） |
| `interpret` に文字列 `{"text":"J"}` | JSON として読み、`J` | 文字のまま | 文字のまま |
| `interpret` に compound `{text:"T"}` | `T` | `T` | `T` |
| `plain:true` | 変わらない | 変わらない | 色だけがなくなる。引用符と空白は残る |

## 共通の性質

- 値が複数あるときは `separator`（なければ `, `）でつなぐ。2つ目以降は1つ目の成分の子になるため、`interpret` では1つ目の色を引き継ぐ。
- ない storage・ないパス・一致しないセレクタ・ブロックエンティティのない座標は、空の文になる。行は失敗しない（26.3。ほかの版はないパスだけを記録）。
- `interpret` で成分として読めない値は空の文になる。複数の値のうち1つだけ読めないときは、読めない値を飛ばしてつなぐ（後者は 26.3 だけで記録）。
- `nbt` 成分に付けた色は、26.x の値の色がない部分（引用符・括弧・区切り）だけに効く。

## BDS との差

- `keybind` は BE にない。`interpret` で `keybind` を含む値を読んだ行は、空の文を出さずに失敗する。
- 16 進の色は近い 16 色にする（既存の `tellraw` と同じ）。
- 仮想 NBT で読めないパス（ブロックの `CustomName`、エンティティの `Brain` など）は、変換時に理由を付けて未対応にする。

## 再実行

```sh
npm run test:servers -- packages/runtime-host/src/text-nbt.servers.test.ts
```

Java の正解を取り直すときだけ `JE2BE_RECORD=1` を付ける。版別の記録には `npm run setup:grammars -- 1.20.6`・`1.21.4`・`1.21.11`・`26.1` の資材が要る。
