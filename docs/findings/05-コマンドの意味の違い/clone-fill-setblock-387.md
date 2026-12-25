# clone・fill・setblock のモード（#387）

対象: Java 26.3、BDS 1.26.66.1、Geyser mappings `e9271c00413bc75d0df5b3c4f1d9ca9c9764d4c7`。
根拠: `packages/bridge/src/block-placement.servers.test.ts`。

## 文法の全形

固定 Java `commands.json` の clone 104形・fill 12形・setblock 5形（計121形）を列挙した。ブロック引数は stone、ディメンション引数は overworld の代表入力。Java の関数読み込みによる構文検査は全形を受理した。

| 条件（重複しない分類） | 形数 | BDS の直接入力 |
| --- | ---: | --- |
| strict なし・ディメンション指定なしの clone | 13 | フィルタの引数順を変更した出力を含め受理 |
| fill の基本形・destroy・hollow・keep・outline・replace・replace filter | 7 | 受理 |
| setblock の基本形・destroy・keep・replace | 4 | 受理 |
| strict を含む形（clone 52・fill 2・setblock 1） | 55 | 構文エラー |
| strict なしのディメンション指定 clone | 39 | 構文エラー |
| fill の replace filter と destroy・hollow・outline の組合せ | 3 | 構文エラー |

この測定はネイティブ命令の構文の有無を示す。ランタイムを含めた再現の可否を示す測定ではない。

## 通常モードの配置結果

29ケースで Java の実行後の保存データから取り出したブロックIDと、BDS の実行後のブロックIDを比較した。検査範囲は `[0,-50,0]..[15,-46,4]` の400ブロック。

- clone は、コピー元に stone・dirt・air、コピー先に glass を置いた。基本形と replace・masked・filtered、それぞれの省略・normal・force・move を比較した。フィルタ付きは BE の `filtered <mode> <block>` の順へ変換する。
  - #1590 で、コピー元とフィルタの stone を gold_block に替えて測り直し、結果は同じだった。stone のフィルタは #1547 からランタイムで処理し、BDS の `clone` には変換しない（[実測](1547-clone-filter-shared-ids.md)）。
- fill は dirt の3×3×3の中央だけを stone にし、glass を基本形・replace・destroy・keep・hollow・outline・replace stone で置いた。
- setblock は既存の dirt に glass を基本形・replace・destroy・keep で置いた。
- clone filtered と fill replace の状態フィルタには、隣り合う `oak_log[axis=x]` と `oak_log[axis=y]` を使った。前者だけを選ぶ出力で、移動元・移動先を含むブロックIDが一致した。

重複領域の move を除く28ケースで、範囲内のブロックIDが Java と一致した。ブロックエンティティの内容、全ブロック状態の逆変換、更新順序、destroy のドロップ、コマンドの結果値全般はこの比較の対象にしていない。

## clone move の重複領域

初期状態: `(1,-49,1)` に stone、`(2,-49,1)` に dirt、`(3,-49,1)` は air。

```mcfunction
clone 1 -49 1 3 -49 1 2 -49 1 replace move
```

Java は `(1,-49,1)` を air、`(2,-49,1)` を stone、`(3,-49,1)` を dirt にした。BDS は構文を受理するが successCount=0 を返し、コピー元の stone・dirt を残した。同じ範囲の normal は両版とも配置を変えず、force は両版の配置結果が一致した。

書き換え器は、同じ原点の整数座標から move の領域が重なると分かる場合に出力を拒否する。原点の混在・ローカル座標・小数相対座標で判断できない場合は警告する。相対座標も、別の軸で分離すると分かれば警告せず出力する。境界と丸めの回帰試験は `packages/core/src/features/block/rewrite.test.ts`。

## strict を落とすと支持更新が変わる

stone `(1,-49,1)` の上 `(1,-48,1)` に torch を置き、次の各命令を strict あり・なしで Java に実行した。clone のコピー元 `(3,-49,1)` は air。

```mcfunction
setblock 1 -49 1 minecraft:air
fill 1 -49 1 1 -49 1 minecraft:air
clone 3 -49 1 3 -49 1 1 -49 1
```

3命令すべてで、Java の strict 付きは torch を残し、通常モードは torch を air にした。BDS の通常モードも torch を air にした。strict の語を落とすだけでは、この支持更新の違いを保てない。
