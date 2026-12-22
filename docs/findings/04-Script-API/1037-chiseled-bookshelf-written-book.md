# 彫刻された本棚のスロットと本の著者（#1037）

2026-12-15 に Java 26.3（Fabric Carpet）と BDS 1.26.70.3（`@minecraft/server` 2.11.0 安定版）で測った。6 冊の本にはそれぞれ別の著者と題を付け、座標順と異なる順序で入れた。Java は擬似プレイヤー、BDS は GameTest の擬似プレイヤーと接続クライアントを使った。サーバーテストのワールドと本は合成した。

## Java 26.3

- 北向きの本棚は、正面から見て上段左から `Slot:0b,1b,2b`、下段左から `Slot:3b,4b,5b`。右クリックした枠に本が入り、`Items[{Slot:4b}].components.minecraft:written_book_content{author:"Author 4"}` のように照合できた。キーを `"minecraft:written_book_content"` と引用しても読めた。違う著者は一致しなかった。
- 素手で枠 4 の本を取り出すと、枠 4 の条件は失敗し、枠 5 の条件は成功した。プレイヤーの持ち物から枠 4 の本の著者と題（`title.raw`）を読めた。

根拠は [Java の実サーバーテスト](../../../poc/chiseled-bookshelf/java.servers.test.ts)。

## BDS 1.26.70.3

北向き（`direction=2`）の本棚は空でも満杯でも `minecraft:inventory` を公開しなかった。6 枠の占有は整数の `books_stored` に出た。

| 正面から見た枠 | 上段左 | 上段中央 | 上段右 | 下段左 | 下段中央 | 下段右 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Java の `Slot` | 0 | 1 | 2 | 3 | 4 | 5 |
| BE の `books_stored` のビット値 | 8 | 16 | 32 | 1 | 2 | 4 |

- 空から Java 枠順 `4, 1, 5, 0, 3, 2` に入れると `0 → 2 → 18 → 22 → 30 → 31 → 63` になった。枠 4 を空けると 61、別の著者の本を同じ枠に入れると 63 に戻った。
- 枠を指定した GameTest の本の使用で、前後の `playerInteractWithBlock` が発火し、位置と使用前の本の著者・題を読めた。この試行の after イベント内の `books_stored` は操作前の値で、数 tick 後に変更を確認できた。GameTest の素手の `interact()` はイベントも棚の変化も観測できなかった。
- 接続クライアントでは、最初の挿入・素手での取り出し・別の本の挿入すべてで前後のイベントが出た。この試行の after イベントでは変更後のマスクを読めた。素手で取り出すとマスクが 2 から 0 に戻り、after イベントの `itemStack` とプレイヤーの持ち物の双方で元の著者と題を読めた。
- 複製先だけを同じ tick に `clone` → `setblock … air destroy` すると、落ちた本の `minecraft:book.author` と `title` を読めた。アイテムエンティティの通常の列挙順は同じ棚でも変わった。別の試行でエンティティ ID を整数として昇順に並べると、満杯・欠けのある棚・入れ直した棚のすべてで、立っている占有ビットの昇順と対応した。この対応を確認したのは固定版の試行内。さらに複製の `books_stored` を 2 に直接変えてから壊すと、6 冊すべてが落ちた。
- `#1012` と同じ `stackSpec` → `buildStack` を通した本で、ネイティブの著者・題が挿入前と複製の破壊後に一致した。検証した署名済みの本は最大スタック数 16 で、`setDynamicProperty` は `UnsupportedFunctionalityError` を返した。挿入前も複製から得た本も `storedItemComponents` に `written_book_content` はなく、著者と題はネイティブの本のコンポーネントにあった。

根拠は [BDS の実サーバーテスト](../../../poc/chiseled-bookshelf/bedrock.servers.test.ts)、[検証パック](../../../poc/chiseled-bookshelf/probe.ts)、[BDS の結果](../../../poc/chiseled-bookshelf/results.bedrock.json)、[接続クライアント](../../../poc/chiseled-bookshelf/client.ts)、[クライアントの結果](../../../poc/chiseled-bookshelf/results.client.json)。

接続試験は固定版のローカル BDS と NetherNet を使う。検証クライアントの依存は一時ディレクトリへ入れる。

```sh
scratch=$(mktemp -d)
npm install --ignore-scripts --prefix "$scratch" bedrock-protocol@3.62.0
NODE_PATH="$scratch/node_modules" node poc/chiseled-bookshelf/client.ts
```

## 実マップの初期状態

原本 ZIP のリージョン NBT を読み取ると、配置済みの本棚 7 個には `Items` の中身がなかった。ZIP の構造物 NBT 14 個もパレットと各ブロックの `nbt.Items` を調べ、構造物内の本棚 7 個はすべて空だった。実装は [#1077](https://github.com/tapu18/mc-je2be-map-converter/issues/1077) で扱う。
