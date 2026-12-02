### storage の各操作と文字列化（#384）

Java 26.3 で記録した `scenarios/datapack/storage-forms.java.json` と、Node のランタイムおよび BDS 1.26.66.1 のランタイム実行結果を照合した。根拠は `packages/bridge/src/runtime-storage-ir.data.test.ts` と `packages/bridge/src/scenario/scenarios.servers.test.ts` の `datapack/storage-forms`。後者は Java・BDS の組を3回実行して成功した。

- `set`・`append`・`prepend`・`insert`・`merge` を、直接値、storage 全体、パスで選んだ複数の compound、文字列の全体・開始位置・終了位置指定で実行した。変更後の値に加え、`execute store` で保存した result と success が一致した。文字列を compound に merge する場合は失敗した。
- パスを省略した `data get storage` の result は、ルートのキー数によらず1だった。リストの get は要素数、`-2.5d` を倍率3で get した結果は -8。存在しないパスと複数値の get は失敗した。
- `abcdef` の開始位置 -3 は `def`、範囲 `2 2` は空文字列、`1 -1` は `bcde` になった。開始位置10や範囲 `4 2` は失敗した。複数の文字列を選んで切り出した結果の append も一致した。
- `string storage` は数値も文字列化する。`1b`・`-2s`・`3`・`9223372036854775807L`・`2.0d`・`-0.0d` は、それぞれ `1b`・`-2s`・`3`・`9223372036854775807L`・`2.0d`・`0.0d` という文字列になった。compound を参照するパスなしの `string storage` は5操作すべてで失敗した。

照合範囲はシナリオに含む具体的な値とパス。チャット表示・永続化・他の数値表記はこの実験の対象に含めていない。float と指数表記等の double はランタイムで理由を返して拒否し、Java の文字列化に合わせる作業を #553 で追跡する。未実装の compute は #552、entity・block の読み取り元はそれぞれ #492 と #179（#483 の調査）で追跡し、台帳に制約と実装候補を記録した。
