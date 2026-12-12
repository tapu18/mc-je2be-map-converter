## カスタムディメンションを使う配布マップの変換レポート（#656）

`sample-map/` の ZIP のうち、`dimensions/<minecraft 以外>/` に領域ファイルを持つ 2 作品を `npm run convert:world` で変換した（2026-12-13、Chunker 1.21.0、BE の起動はしていない）。作品 A は DataVersion 4671（1.21.11 の文法）、作品 B は DataVersion 3953（1.21 の文法）。

| 警告コード | 重大度 | A | B |
| --- | --- | ---: | ---: |
| `WORLD_CUSTOM_DIMENSION`（ディメンションごと） | 要対応 | 2 | 4 |
| `DP_CUSTOM_DIMENSION`（`execute in`） | 要対応 | 30 | 120 |
| `DP_CUSTOM_DIMENSION_CONDITION`（`execute if\|unless dimension`） | 注意 | 0 | 4 |
| `CHAIN_DIMENSION`（既存） | 要対応 | 395 | 7 |
| `ENTITY_DIMENSION`（既存） | 要対応 | 135 | 52 |
| `FORCELOAD_CUSTOM_DIMENSION`（既存） | 要対応 | 1 | 2 |

- `WORLD_CUSTOM_DIMENSION` が数えた領域ファイルは、A が地形 32・エンティティ 18、B が地形 66・エンティティ 46。
- 関数ファイルを文字列で検索した `in <カスタムディメンション>` の行と突き合わせた。A の 30 行はすべて `DP_CUSTOM_DIMENSION` が付いた。B で付かなかったのは 13 行で、2 行はコメント、11 行は別の理由（マクロの引数の型 10 行、マクロの形 1 行）で既に警告が出ていた。無警告で通過した行はない。
- 名前が `.mcfunction` だけのファイル（空の関数名）が B にあり、変換器はこれも読む。B の 120 行のうち 15 行はこの種のファイルにある。
