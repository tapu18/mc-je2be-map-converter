# 許諾作品に出るマクロ行の 7 つの形（#1630）

2026-12-26、Java 26.3・1.20.4・1.20.5 で記録し、それぞれの版のワールドを変換して BDS 1.26.71.1 で照合した。
シナリオは自作で、`scenarios/convert/` の `macro-lines`・`macro-lines-1-20-4`・`macro-lines-1-20-5` と、試験プレイヤーを使う `macro-lines-players`・同 `-1-20-4`・`-1-20-5`。

## 許諾作品 3 本での件数

[許諾台帳](../../world-permissions.md)の 3 本を、`node tools/macro-template-corpus.ts` と `npm run convert:world` に通した（`b6630b9a`）。

| 作品 | マクロ行 | 型紙になった行 | 変換レポートで警告の出た行 |
| --- | ---: | ---: | --- |
| リバーシ | 60（版別のオーバーレイ 3 組に 20 行ずつ） | 60 | 0 |
| 巻き戻しサテライト | 1 | 1 | 0 |
| 脱出10秒前 | 34 | 34 | 4（`recipe give` 2 行が `DP_RECIPE_UNCONVERTED`、`recipe take` 2 行が `DP_RECIPE_TAKE`） |

警告の 4 行は、マクロのためではなく、指しているレシピの結果にコンポーネントが付いていて変換できないため（#1640）。

## 照合した形

「一致」は 3 つの版とも、下の値のすべてで Java と同じ結果だったことを指す。版の間で Java の結果が違ったのは `append value $(v)` だけだった。

| 形 | 穴に入れた値 | 結果 |
| --- | --- | --- |
| `execute positioned $(p) as @e[…] if data entity @s {…} run function … {p:"$(p)"}` | 小数の座標 3 通り、`~4.0 ~ ~`、読めない `1 2` | 一致 |
| `execute … store result entity @s data.….$(d) byte 1 run function …` | `north`、`north_east`、引用符付きのキー、読めない `a b` | 一致 |
| `execute if entity @a[advancements={…={$(name)=true}}] run function …` | 達成した基準、未達成の基準、存在しない基準 | 一致 |
| `data modify storage … 添字[$(n)]`・`[-$(n)]` | 先頭、末尾、範囲外、同じ値の書き直し、`-0` | 一致 |
| `data modify storage … set value '{"text":"0$(n)"}'`・`append value '[…,$(c),…]'` | 数、空白を含む文字、JSON の断片、引用符を壊す `it's` | 一致 |
| `data modify storage … set from storage ….$(phase)[$(i)].id` | ある要素 2 通り、範囲外、ないキー | 一致 |
| `data modify storage … append value $(v)` | 整数、小数、文字列、複合、リスト、読めない値 | 一致。1.20.4・1.20.5 は型の違う要素を拒み、26.3 は受け入れる。この差も再現した |
| `data modify entity @s item set from storage ….$(phase)[$(i)]…` | ある要素 2 通り、範囲外 | 一致 |
| `data modify entity @s text set value …$(v)…` | 文字 2 通り、同じ値の書き直し | 成否は一致（画面の文字は見ていない） |
| `data modify entity @s $(path) set value $(v)`（marker） | `data.v`、`data.n.m[{a:1}].b`、`Rotation[0]` | 一致 |
| 同上 | 知らないパス `Foo.bar`、`data` を複合でない値にする | **違う**（下） |
| `setblock $(x) -58 $(z) stone_button[face=floor] destroy` | 空気、板材の上書き、`~4` と `~`、読めない `20.5`・`^1` | 一致（ボタンの水平の向きは BE の状態にないので見ていない） |
| `execute if score … run setblock $(x) … <色>_concrete` | 色ごとに 1 か所 | 一致 |
| `setblock 26 $(y) 24 gold_block` | 置ける高さ、同じブロック、世界の外の 400 | 一致 |
| `setblock $(x) -58 28 $(b)` | `gold_block`、存在しない ID | **違う**（下） |
| `tp @s @e[…,nbt={data:{key:$(u)}},limit=1]`・`kill @e[…同じ…]` | int 配列、文字列、一致しない値 | 一致 |
| `recipe give`・`take @a <名前空間>:<前半>$(name)` | 変換した独自レシピ 2 通り（`/` を含む）、バニラ 2 通り、存在しない ID | tick をまたげば一致。同じ tick では**違う**（下） |
| `experience set @s $(level) levels` | 5、0、30、読めない `-1`・`1.5` | 一致 |

## 違ったもの

| 行 | Java | BE | 受け持ち |
| --- | --- | --- | --- |
| marker の `Foo.bar` に `1` | 成功 1（値は残らない） | 失敗 0 | #492 |
| marker の `data` に `3` | 成功 1。`data` が空になる | 失敗 0。元の `data` が残る | #492 |
| ブロック ID の穴に `gold_block` | 置く | 置かない（`DP_MACRO_ARGUMENT_TYPE`） | #615 |
| ブロック ID の穴に存在しない ID | 関数ごと動かない | その行だけ失敗し、ほかの行は動く | #615 |
| 同じ tick の `recipe give X` → `take X` | `take` は 2 人とも成功し、忘れる | `take` は 0 で、後の tick でも覚えたまま | #1687 |
| 同じ tick の `give X` → `give X`、`take X` → `take X` | 2 回目は 0 | 2 回目も 2 | #1687 |
| 同じ tick の `take X` → `give X` | `give` は 2 | `give` は 0 | #1687 |

## 旧版の試験プレイヤー

Java 1.20.4・1.20.5 でも、Fabric Loader 0.20.1 と Carpet を JRE 25 で動かして、偽プレイヤーの生成・`recipe`・`experience`・NBT の観測ができた。1.20.4 用の Carpet の配布はなく、1.20.3 用（1.4.128）を使った。固定した版は `packages/bridge/src/scenario/legacy-carpet.json`。
