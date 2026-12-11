# 保存済み forceload と遠方のコマンドブロック（#652）

Java 26.3、Chunker 1.21.0（出力形式 `BEDROCK_R26_60`）、BDS 1.26.66.1、安定版 Script API 2.11.0 で確認した。根拠は `packages/bridge/src/saved-forceload.servers.test.ts`。

| 条件 | 観測 |
| --- | --- |
| Java で `forceload add 4096 -4096` | 対象チャンク (256, -256) のリピートコマンドブロックが、プレイヤー不在でもスコアを増やした。保存後は Overworld の `data/minecraft/chunk_tickets.dat` に `minecraft:forced` として記録された。 |
| Chunker 単体の出力を BDS で起動 | `tickingarea list all-dimensions` は `No ticking areas exist in any dimension.` と報告した。対象位置 (4096, -60, -4096) は検証パックから未読込と判定された。 |
| 生成した初期化パック付きで BDS を起動 | 変換レポートでは 1 領域・1 チャンクが復元対象になった。初回起動と同じワールドを再起動した後の両方で、スコアを 0 に戻してから再び増えることを確認した。 |

BDS の各起動では検証ブリッジの既定 ticking area を無効にし、プレイヤーや偽プレイヤーを参加させていない。再現は `npm run test:servers -- packages/bridge/src/saved-forceload.servers.test.ts`。

既存の `datapack/execute-extra` でも `forceload add -16 0` で保存したチャンクが BE で読み込まれた。X=-2 の marker の `align_xyz` の位置と、`align_xyz`・`align_xz` の回転が Java の正解データと一致した。
`align_xz` の Y は Java の -59.3 に対し、BDS では -59.29999923706055（単精度に丸めた値）だった。
