# `recipe give`・`recipe take`（#896）

2026-12-14 に Java 26.3（Carpet の試験プレイヤー 2 人）と BDS 1.26.70.3（SimulatedPlayer 2 人）で、同じ命令を同じ順に実行して比べた。根拠は `packages/bridge/src/recipe.servers.test.ts`（3 回連続で通過）。BE の独自レシピは、検証用のビヘイビアーパックに `recipes/*.json` で入れた。

| 事実 | 根拠 |
| --- | --- |
| BE に `recipe give`・`recipe take <プレイヤー> <ID>` があり、両方の版が知るレシピでは、Java の結果の値と BE の `successCount` が一致する。値は、解放状態が変わったプレイヤーの人数。2 人とも変われば 2、1 人だけなら 1、すでに覚えている（忘れている）なら 0 | 同テストの `shared` |
| データパック（BE ではビヘイビアーパック）の独自レシピも、`名前空間:名前` の ID のまま同じ結果になる | 同上（`je2be:probe`） |
| 存在しない ID は、両版とも結果 0。Java は `Unknown recipe` のエラー、BE はエラーなしの成功件数 0 | 同上（`je2be:missing`）。Java の文は使い捨ての測定 |
| `*` は違う。Java の結果は変わったレシピの延べ数で、変化がなければ 0（失敗）。BE は変化の有無によらず、プレイヤーの人数を返す | 同テストの `wildcards` |
| BE は `minecraft:` を省いた ID を見つけない（`stick` は 0、`minecraft:stick` は成功）。Java は補う | 同テスト |
| `/` を含む ID（Java 26.3 の醸造レシピ `minecraft:brewing/…`）は、BE で構文エラーになる | 同テスト |
| Java 26.3 のバニラレシピ 2,042 件の ID を BE の `recipe give` に渡すと、779 件が成功、984 件が成功件数 0、279 件（醸造）が構文エラーだった | 使い捨ての測定。テストには残していない |

`node_modules/@minecraft/server/index.d.ts`（2.11.0）には、レシピの解放を読み書きする API がない。あるのはゲームルールの `doLimitedCrafting`・`recipesUnlock`・`showRecipeMessages` だけ。

`doLimitedCrafting` のもとで、BE の作業台が未解放のレシピを実際に拒むかは測っていない。SimulatedPlayer にクラフトさせる手段がないため。#1023 で扱う。

## 変換での扱い

独自レシピの行は #1043 で変わった。今の扱いは[定形・不定形レシピの変換](1043-recipe-conversion.md#変換での扱い)にある。以下は #896 の時点の記録。

実装は `packages/core/src/features/recipe/rewrite.ts`。調査用の配布マップの関数にある `recipe` 25 行（2 本。マクロ 1 行を含む）は、どれもデータパックの独自レシピを指す。独自レシピの定義は BE に移していない（#1023、#718）。

| 行 | 変換 | レポート | 重さの根拠 |
| --- | --- | --- | --- |
| バニラの ID | BE のコマンド。`minecraft:` を補う | 注意 `DP_REWRITE_CHANGED` | ID が BE にあれば結果が一致し、なければ失敗する |
| `*` | BE のコマンド | 注意 `DP_REWRITE_CHANGED` | 変化がないときの成否だけが違う |
| 独自レシピの `give` | 失敗 | 要対応 `DP_RECIPE_GIVE` | Java では覚えて作れるようになるものが、BE では作れない |
| 独自レシピの `take` | 失敗 | 注意 `DP_RECIPE_TAKE` | レシピがないので「覚えていない」状態は Java と同じ。違うのは行の成否だけ |

コマンドブロックの行は `CMD_` で始まる同名のコードになる（バニラの ID と `*` は `CMD_REWRITE_CHANGED`）。

マクロ行の `recipe give @a 名前空間:$(id)` は、以前は引数の型が未対応で、関数ごと同梱から外れていた。型紙で読むようにし、関数の残りの行は動くようにした。値が `*` になる場合は形が変わるため、実行時に拒む。

#1023 などで独自レシピの定義を同じ ID で移せば、`give`・`take` の行は ID を変えずに BE へ任せられる。
