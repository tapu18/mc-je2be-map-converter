# Windows・macOS での変換の準備と実行（#929）

GitHub Actions の `windows-latest`（x64）と `macos-latest`（arm64）で、Node.js 24.24.0 と Temurin 25.0.5 を使い、空の `servers/` から `setup:converter` → `build:runtime-host` → `convert:world` を実行した（2026-12-20、[実行 50514674276](https://github.com/tapu18/mc-je2be-map-converter/actions/runs/50514674276)）。入力は `tools/converter-smoke.ts world` が作る合成ワールド（Java 26.3 の形式。石の床、コマンドブロック1個、スコア1件、入れ子のフォルダの関数1個）で、配布マップは使っていない。

- 両方の OS で `.mcworld`・`.report.json`・`.report.md` ができた。`.report.json` は、同じ入力を Linux x64 で変換した結果と `input`・`output`・`markdown`（パス）・`converterVersion` を除いて一致した。`.mcworld` の中身どうしは比べていない
- 変換の前後とも、`servers/` の直下は `geyser-source`・`grammars`・`mappings`・`reports-26.3`・`tools` だけだった。BDS の実行ファイルと Fabric・Carpet の JAR はない（`tools/converter-smoke.ts servers`）
- Java 17 だけを `JAVA_HOME` に置き `PATH` を空にすると、`setup:converter` は使えなかった Java とその版、入手先、`--java` を表示して終了コード 1 で終わり、`servers/` を作らなかった
- `npm run setup:converter -- --accept-mojang-eula --java <値>` の引数は、PowerShell 7.6.11、Windows PowerShell 5.1.26100.34029、コマンドプロンプトのどれでもスクリプトに届いた

合成ワールドの地形が変換されることは Linux x64 の出力で確かめた。BDS 1.26.70.3 で読み込むと、`(1..3, 0, 2)` は石、`(2, 1, 2)` は南向き（`facing_direction` 3）のコマンドブロックで、スコア `kept` は 42 だった（検証ブリッジの `blocks`・`scores` による一度きりの確認。Windows・macOS の出力は BDS で読み込んでいない）。
