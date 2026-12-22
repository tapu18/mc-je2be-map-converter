# Geyser 取得済み環境での対応表の版上げ（#1061）

固定版 Java 26.3 の `reports/blocks.json` を使用した。旧 revision の
`blocks.nbt`（`e9271c0`、SHA-256 `efc9305b53fc170dd153eb417e003a61f2b17f924592892726ecffc3dce58536`）
を取得先の親ディレクトリに置き、`npm run setup:mappings -- --source-dir <親> --out <出力>` を実行した。
別の出力先を指定して同じ処理を `--offline` でも実行した。また、
`servers/geyser-source/blocks.nbt` に同じ旧ファイルを置き、同梱 Java を指定して
`npm run setup:converter -- --accept-mojang-eula --java <Java>` を実行した。

3 経路で生成した `mappings.json` はバイト単位で一致した。記録された revision は
`03224e6f18805cfccff3bea37770320cb62193d2` で、ブロック 35,723 状態、アイテム 1,658 件、
サウンド 1,970 件、パーティクル 92 件だった。旧 `blocks.nbt` は元の位置に残った。
`geyser-cache.test.ts` では、固定 revision 用のサブディレクトリにある破損ファイルを
SHA-256 不一致として検出することも確かめる。

`mappings.servers.test.ts` を BDS 1.26.70.3 で実行し、再生成した表の代表ブロック状態と
アイテムを読み書きできることを確認した。`carpet-player.servers.test.ts` では、固定版 Fabric Loader
と Carpet を配置した Java 26.3 で、擬似プレイヤーの移動・インベントリ取得・レバー操作が通った。
