# Java 26.4 の commands.json の引数の書き方（#1007）

2026-12-21、Java 26.4 の配布サーバー（SHA-1 `61082a6d523bb729ae1e775a0c3c74bdee576c27`）で `--reports` を実行し、固定版 26.3 の `commands.json` と同じパスの節どうしで比べた。引数の節は両版とも 1,277 個で、パスの増減はない。

26.4 では `parser` と `properties` がなくなり、`argument: { type, ...属性 }` になった。

| 26.3 | 26.4 の `argument` |
| --- | --- |
| `brigadier:bool` / `integer` / `float` / `double` | `minecraft:` の同名の型。`min` / `max` は同じ |
| `brigadier:string`（`type` が `word` / `phrase` / `greedy`） | `minecraft:word` / `minecraft:quoted_string` / `minecraft:greedy_string` |
| `minecraft:entity`（`amount: single` / `multiple`、`type: players` / `entities`） | `single_result: true` / `false`、`players_only: true` / `false` |
| `minecraft:score_holder`（`amount: single` / `multiple`） | `multiple: false` / `true` |
| `minecraft:resource_key`（`advancement`、`recipe`、`worldgen/structure`、`worldgen/template_pool`） | `minecraft:resource`（`registry` は同じ） |
| `minecraft:resource_or_tag_key`（`worldgen/structure`） | `minecraft:resource_or_tag`（`registry` は同じ） |

`packages/core/src/command/command-tree.ts` の `normalizeCommandTree` は 26.4 の書き方を 26.3 の書き方へ直す。直した後の 1,277 個の型はすべて `ARGUMENT_PARSERS` にある。直しても残る差は次のとおり。

- `registry: minecraft:mob_effect` の 2 か所が `resource` から `resource_or_tag` に変わった。
- `brigadier:integer` の 3 か所に `min: 0, max: 3` が付いた。
- `minecraft:time` の 2 か所から `min: -2147483648` がなくなった。
- `vec2` / `vec3` に `auto_center`、`loot_table`・`loot_modifier`・`loot_predicate`・`slot_source`・`context_int_provider`・`context_float_provider` に `context` が付いた。今のパーサはどちらも読まない。

節には `permissions` と `custom_suggestion` も付くが、パーサは読まない。両版とも `long` の引数はない。

根拠：`packages/core/src/command/command-tree.test.ts`（表の各行と、両方の書き方の同じ木で結果が一致すること）。実物の比較は上記の配布サーバーから生成したレポートで行った。レポートは Mojang のデータのためリポジトリに入れない。
