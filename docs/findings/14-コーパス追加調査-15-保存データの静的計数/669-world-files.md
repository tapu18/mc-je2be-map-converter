## ワールド同梱のリソースパックと構造物ファイル（#669）

`sample-map/` の ZIP 20 本のうち、直接 `level.dat` を含む 18 ワールドを `JavaWorld.resourcePacks()`・`generatedStructures()`（`packages/converter/src/java-world.ts`）で読んだ（2026-12-13）。残る 2 本（map-10、map-19）は ZIP の中に `level.dat` が直接なく、調べていない。

| 作品 | DataVersion | リソースパック（バイト） | 構造物 `.nbt` |
| --- | ---: | --- | --- |
| map-07 | 5023 | `resourcepacks/resources.zip`（258,776） | — |
| map-13 | 3700 | `resources.zip`（217,435） | — |
| map-20 | 4189 | `resources.zip`（6,370,900） | `generated/minecraft/structures/` 24 |
| map-03 | 4671 | — | `generated/minecraft/structures/` 14 |
| map-11 | 4671 | — | `generated/minecraft/structures/` 23 |
| map-09 | 3953 | — | `generated/minecraft/structures/` 1 |
| map-17 | 4189 | `resources.zip`（10,455,309） | — |
| map-04 | 4903 | — | `generated/minecraft/structure/` 39 |

- リソースパックは 4 作品、構造物は 5 作品・101 ファイル。
- 26.x の 2 作品では置き場所が違った。リソースパックは `resourcepacks/` の中、構造物のフォルダ名は単数形の `structure`。変換器は新旧両方の場所を調べる。
- map-07・map-20・map-04を `convert` CLI で変換した（Chunker 1.21.0、BE の起動はしていない）。対応する `WORLD_RESOURCE_PACK`・`WORLD_GENERATED_STRUCTURES` が JSON と Markdown に出て、`UNCLASSIFIED` は 0 件だった。
- 同じ 3 作品の出力には、リソースパックも `.mcstructure` もなかった。`db/` の LevelDB のキーを全部読んだところ（7,502・84,662・101,898 件）、`structure` を含むキーは 0 件だった。
