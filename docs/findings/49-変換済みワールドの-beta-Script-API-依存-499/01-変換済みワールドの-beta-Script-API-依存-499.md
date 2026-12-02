## 変換済みワールドの beta Script API 依存（#499）

2026-12-02、`89e11a9` の [変換 CLI 実機テスト](../../../packages/bridge/src/convert-cli.servers.test.ts) を Java 26.3 と BDS 1.26.66.1 で実行し、1 件成功した。`JE2BE_ACCEPTANCE_ARTIFACTS` で保存した `fixture.mcworld` の `je2be_init` は `@minecraft/server` の `2.12.0-beta` を要求していた。各 Linux BDS の新しいワールドディレクトリへ同じアーカイブを展開し、ブリッジパックを追加せずに起動した。3 版とも `Experiment(s) active: gtst` が出た。起動後にコンソールで `scoreboard players list kept` を実行した。

| BDS | スクリプトとスコアのログ |
| --- | --- |
| 1.26.63.1 | 依存エラーなし。`[je2be] initialized 2 named scores, 0 entity placements, 0 entity errors`、`- t: 42 (t)` |
| 1.26.66.1 | 依存エラーなし。`[je2be] initialized 2 named scores, 0 entity placements, 0 entity errors`、`- t: 42 (t)` |
| 1.26.70.26 Preview | `Server started.` が出た。パックの実行はモジュール依存エラーで失敗し、初期化ログはなく、`Player kept has no scores recorded` が出た |

BDS 1.26.70.26 Preview のスクリプトエラー（時刻の接頭辞を省略）。

```text
[Scripting] Plugin [je2be init - 0.1.0] - failed to create context.
[Scripting] Plugin [je2be init] - module [je2be init - 0.1.0] requested invalid version [2.12.0-beta] of [@minecraft/server].
Current [beta] version is [2.13.0-beta].
[Scripting] Plugin [je2be init - 0.1.0] - run failed, no runtime or context available.
```

Preview は [公式の Linux 配布ファイル](https://www.minecraft.net/bedrockdedicatedserver/bin-linux-preview/bedrock-server-1.26.70.26.zip) を使用した。実行条件と型検査の結果は [#499](https://github.com/tapu18/mc-je2be-map-converter/issues/499) に記録した。
