# ブロックタグの `fill … replace #<タグ>`（#1422）

対象: Java 26.3、BDS 1.26.71.1。
根拠: シナリオ `datapack/fill-block-tag`（関数）と `convert/fill-tag-chain`（コマンドブロックのチェーン）。連続 3 回、スコアとブロックが Java の記録と一致した。

BE の `fill` にはタグを書けない。変換時にタグを BE のブロックの条件に開き、ランタイムが条件ごとに `fill` を続けて実行する（#1085 と同じ経路）。次の形で、成否・変更数・配置が一致した。

- バニラのタグ（`#wool`、`#mineable/pickaxe`）と、データパックのタグ（入れ子、`replace`、`required: false`）
- 状態付き（`#logs[axis=x]`）。その状態を持たないブロックは、Java でも一致しない
- 置くブロックがタグに入っている場合。すでに置く状態のブロックは数えない
- 一致するブロックがない範囲と、空のタグ。どちらも失敗し、結果は 0
- 空気を含むタグ、ローカル座標、`return run`、条件付きのコマンドブロック

BE の空気は 1 種類なので、`air` だけのタグでも `cave_air` だった場所が置き換わる。Java は `cave_air` を残した（3 個に対して BE は 4 個）。

## BE のコマンドで指定できないブロック

バニラのタグ 300 個を開いた 1,337 通りの条件を、BDS で `fill … replace <条件>` として実行した。35 個の ID が構文エラーになった。`BlockTypes.get` はどれも返すので、型の一覧では見分けられない。

- `moving_block`（Java の `moving_piston`）、`end_gateway`、`unknown`（`test_block`・`test_instance_block`）
- 羊毛とコンクリートの重ねたハーフブロック（`white_wool_double_slab` など 32 個）

1 つでも混ざると `fill` 全体が失敗するため、変換時に条件から除き、警告を出す。

## `getBlocks` の種類の条件

`Dimension.getBlocks` に `includeTypes: ["minecraft:sand"]` を渡すと、`red_sand` も数えた（`sand` 2 個と `red_sand` 1 個の範囲で 3）。`excludeTypes` に `minecraft:sand` を渡したときも `red_sand` が除かれた。`fill … replace minecraft:sand` は `sand` だけを置き換える。両方を含むタグの変更数には影響しない。

## 時間

ゲーム内で `Date.now()` により 1 回ずつ測った。

| 処理 | 時間 |
| --- | ---: |
| 一致のない `fill`、5 ブロック、200 回 | 2 ms |
| 一致のない `fill`、32,768 ブロック、20 回 | 12 ms |

`#mineable/pickaxe` は 600 個の `fill` になる。推定では、32,768 ブロックの範囲で 1 回に約 0.4 秒かかる（1 回あたり 0.6 ms とすれば）。許諾作品のタグは 2〜16 個で、範囲も小さい。
