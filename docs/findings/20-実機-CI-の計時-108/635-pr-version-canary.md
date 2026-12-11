# PR の Version canary の短縮と取り消し（#635）

2026-12-12（JST）に PR #849 で実測した。所要時間は Actions のジョブの開始から完了まで。

| PR の実行 | head | canary ジョブ | 実サーバー | Java シナリオの再記録 |
| --- | --- | --- | --- | --- |
| [#618 のフル canary](https://github.com/tapu18/mc-je2be-map-converter/actions/runs/47229052956) | 変更前 | 82分23秒 | 69分32秒 | 10分57秒 |
| [#849 の短縮版の試行](https://github.com/tapu18/mc-je2be-map-converter/actions/runs/48825052715) | `74b4ce0` | 3分8秒 | 56秒 | スキップ |
| [#849 の初期化パックを使った試行](https://github.com/tapu18/mc-je2be-map-converter/actions/runs/48826128420) | `01d1a9a` | 2分32秒 | 36秒 | スキップ |

PR #849 の [初回実行](https://github.com/tapu18/mc-je2be-map-converter/actions/runs/48824774531) は 16:26:41 UTC に開始した。同じ PR に `74b4ce0` を push した後、16:27:11 UTC に API 導入と Node テストのステップが自動で取り消された。

短縮版の両試行では、候補 Java 26.4 と BDS 1.26.70.3 に対するブリッジの11件が成功した。固定 Geyser 表が要求する `java-blocks.json` と候補 Java の生成データのハッシュが異なり、対応表の準備と `output-world.servers.test.ts` が同じ不一致で止まった。その後の `startup.servers.test.ts` は候補 Java が生成した文法データで `scoreboard players add` の引数型を解決できず、BDS の起動前に失敗した。根拠は各 run の `version-canary` 成果物にある `mappings.log` と `servers.log`。固定表の検査は準備段階に残し、安定版 API の代表実機テストには BDS 上でランタイムバンドルを直接読み込む `bundle.servers.test.ts` を選んだ。候補版への追従は #850 で扱う。
