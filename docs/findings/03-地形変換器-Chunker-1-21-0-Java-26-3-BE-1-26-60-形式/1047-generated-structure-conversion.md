# ワールド直下の構造物の変換（#1047）

Java 26.3、Chunker 1.21.0（出力 `BEDROCK_R26_60`）、BDS 1.26.70.3 で、[合成ワールドの変換テスト](../../../poc/world-generated-structures/load.servers.test.ts)を実行した。

- Java の `place template probe:rooms/hall` は、同じ ID のデータパック構造物のダイヤブロックより、ワールドの `generated/probe/structure/rooms/hall.nbt` の金ブロックを選んだ。
- 変換済みワールドでは、Chunker が保持した `structureName = "probe:rooms/hall"` を使って、BDS の LOAD ブロックが直上の赤石で同梱テンプレートを読み込んだ。金ブロックと向きのある階段・チェストが置かれ、明示 air の位置は消え、未記録セルのダイヤブロックは残った。
- BDS の `structure load` はスラッシュを含む ID を引用符なしで渡すと構文エラーになり、`"probe:rooms/hall"` と引用すると読み込めた。変換したデータパックの関数はこの ID と、別のデータパック固有のテンプレートを配置した。旧 `structures/` から変換した `"legacy:rooms/hall"` も、明示 air と未記録セルを区別して配置した。
- 変換レポートには水没、チェストの NBT、防具立て、構造物 ID と出力パスの衝突、不正な入力ファイルを記録した。出力した階段は第一層にあり、第二層は全セルで `-1` だった。

```sh
npm run test:servers -- poc/world-generated-structures
```
