## パスを省略した `function … with storage <source>`（#606）

Java 26.3 と変換後のランタイム（BDS 1.26.66.1）で、パスを省略した `function <fn> with storage <source>` を [storage-macro-root](../../../scenarios/datapack/storage-macro-root.json) で比べた（`bedrockRuntime: "actions"`、正解は `storage-macro-root.java.json`）。BDS の照合は3回連続で完全一致した（`packages/bridge/src/scenario/scenarios.servers.test.ts`）。Node のランタイムでも一致した（`packages/runtime-host/src/macro-storage-root.data.test.ts`）。

Java 26.3 の挙動（実測）:

- storage のルート複合タグの各キーがマクロ引数になる。使わないキー（`extra`）があっても成功する
- 数値は型の接尾辞なしで展開される（`5b` → `5`、`1.5f` → `1.5`）。複合タグとリストは SNBT で展開され、`'$(nested)'` は `{a:1,b:[1,2],s:"x y"}` になる
- 必要なキーがない storage、未作成の storage、`data remove` で空にした storage は、マクロ関数の呼び出しが失敗し、`execute store success` で 0 が入る
- マクロ行のない関数は、未作成の storage を指定しても実行される（`plain` に 2 件）
- `return` のない関数の呼び出しが成功しても、`execute store success` は値を書かない（`root_ok`・`plain_present`・`plain_absent` が保存データにない）
- 空にした storage は保存データに残らない（観測で `m2:root_emptied` が出ない）。そのため観測の対象から外した
