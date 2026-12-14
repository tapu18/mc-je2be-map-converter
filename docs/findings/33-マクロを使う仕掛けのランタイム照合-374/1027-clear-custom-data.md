# `clear` の `custom_data` をマクロで比較する（#1027）

Java 26.3（Carpet の擬似プレイヤー）と BDS 1.26.70.3 で、固定 ID の `clear` に文字列と数値を渡した結果が3回一致した。文字列には空白を含め、同じ値を持つ別 ID のアイテムと、数値と同じ表記の文字列を対照に置いた。件数照会、無制限の削除、上限1個の削除、残った数値一致の個数は順に `[2, 2, 1, 1]` だった。

根拠は `packages/runtime-host/src/item-command.servers.test.ts` の `matches Java 26.3 clear macros with string and numeric custom_data values in BDS (#1027)`。ローカルでは `npx vitest run --config vitest.servers.config.ts packages/runtime-host/src/item-command.servers.test.ts -t '#1027'` を3回実行した。

配布マップ「この家には玄関がない」のコピーを Java 1.21.11 の文法で `convert:world` に通した。出力の `datapacks.js` に `item:find/recipe_check` の4行と `room:open/setup` の2行があり、どちらにも `clear` のマクロ IR が1行あった。レシピ解放には既存の未対応警告が出た。配布マップでは変換出力を確認し、サーバーでの比較には独自データを保持できる鉄の剣と鉄の斧を使った。
