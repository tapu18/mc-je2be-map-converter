# 読み込まれない関数を参照する関数タグ（#630）

Java 26.3 と 1.20.4（対象の最古の版）の実サーバーに、構文エラーで読み込みに失敗する関数 `t:bad` と、それを `minecraft:load`・`minecraft:tick`・独自タグから参照するデータパックを置いて `reload` し、各タグの実行結果とログを記録した。両版の結果は同一だった。

- 根拠: [`packages/bridge/src/function-tag-missing.servers.test.ts`](../../../packages/bridge/src/function-tag-missing.servers.test.ts)、記録 [`function-tag-missing.java.json`](../../../packages/bridge/src/function-tag-missing.java.json)

## 結果

| タグ | 値 | Java の結果 |
| --- | --- | --- |
| `minecraft:load` | `t:load_good`, `t:bad` | タグごと読み込まれない。`reload` で `t:load_good` も実行されない |
| `minecraft:tick` | `t:tick_good`, `t:bad` | タグごと読み込まれない。`t:tick_good` は1秒待っても1回も実行されない |
| `t:mixed` | `t:a`, `t:bad` | `function #t:mixed` は `Can't find any functions for name t:mixed`。`t:a` も実行されない |
| `t:nested` | `#t:mixed`, `t:b` | 読み込まれない（参照先のタグが読み込まれないため連鎖する） |
| `t:undefined` | `t:a`, `t:nonexistent`（どこにも定義がない） | 読み込まれない（読み込み失敗と未定義は同じ扱い） |
| `t:optional` | `t:a`, `{"id": "t:bad", "required": false}` | 読み込まれ、`t:a` だけ実行される |
| `t:clean` | `t:b` | 読み込まれ、実行される（同じパックの他のタグは影響を受けない） |

- ログには関数ごとに `Failed to load function t:bad`、タグごとに `Couldn't load tag <タグ> as it is missing following references: <参照>` が出る。
- 読み込まれないタグや関数を呼ぶ関数は読み込まれる。`function #t:mixed` や `function t:bad` の行は何もせず、その関数の後続の行は実行される（`tag_caller_after`・`direct_caller_after` が 1）。
- `t:bad` を直接実行すると `Unknown function t:bad`。

## 変換での扱い（同じ PR で実装）

- 参照先が Java でも読み込まれない（未定義、Java でも失敗する）タグは、ランタイムでも Java と同じく読み込まず、変換レポートに `DP_TAG_NOT_LOADED` を出す。ランタイムは例外で止まらず、他のタグ・関数・コマンドブロックは動く。
- Java では読み込まれるが変換器が除外した関数への参照は、Java と結果が変わる。タグ全体を捨てると `minecraft:load` などの他の関数まで止まるため、その参照だけを省略可能（`required: false`）に変えて同梱し、`DP_TAG_ENTRY_OMITTED` を出す。
- 変換後の BDS 1.26.66.1 で、除外された関数を `minecraft:load`・`minecraft:tick` が参照していても、残りの load・tick 関数とコマンドブロックから起動する関数が動くことを [`packages/runtime-host/src/omitted-tag.servers.test.ts`](../../../packages/runtime-host/src/omitted-tag.servers.test.ts) で確かめた。
