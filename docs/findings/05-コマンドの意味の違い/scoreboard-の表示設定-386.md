# scoreboard の表示設定（#386）

Java 26.3 と BDS 1.26.66.1 を [実サーバーテスト](../../../packages/bridge/src/scoreboard-display.servers.test.ts) で比較した。Java は `save-all flush` 後の `data/minecraft/scoreboard.dat`、Bedrock は固定 Script API の `getObjectiveAtDisplaySlot` と `getScores` で読み返した。クライアントの画面描画は検証していない。

| 操作 | 実測 |
| --- | --- |
| `setdisplay sidebar` / `list` / `below_name` に目的を設定、別の目的へ切替、目的を省略して解除 | 各操作後の全3スロットの目的 ID が両版で一致した。既存の偽プレイヤーのスコア17も保持された。`below_name` は BE の `belowname` へ書き換えた。 |
| `setdisplay sidebar.team.<色>` の設定・解除 | 全16色で Java の保存スロットを確認した。BDS は設定・解除とも構文エラー。既存の書き換え器も unsupported と判定した。 |
| `objectives modify` の displayname、displayautoupdate、rendertype hearts/integer、numberformat の解除/blank/fixed/styled | Java の関数読み込みで全8形を受理した。BDS は同じ入力を全て構文エラーにした。 |
| `players display name` の設定/解除、`players display numberformat` の解除/blank/fixed/styled | Java の関数読み込みで全6形を受理した。BDS は同じ入力を全て構文エラーにした。 |
| `players enable @a trigger_probe` | Java の関数読み込みで受理し、BDS は構文エラーにした。この試験にはプレイヤーがいないため、trigger の有効化や再入力の意味は未検証。 |
| 存在しない目的を sidebar に設定 | Java は Unknown scoreboard objective。BDS ブリッジの応答は `ok: true` だが `successCount: 0`。構文受理と操作成功は区別する必要がある。 |

チーム色は black、dark_blue、dark_green、dark_aqua、dark_red、dark_purple、gold、gray、dark_gray、blue、green、aqua、red、light_purple、yellow、white を確認した。Java 専用設定の入力はテスト内に列挙している。表示名や数値形式のコマンドを BDS が直接受理しないことは、ランタイムでの再現不可能を意味しない。残る方式・実装の判断は #564、有効化の中核実装と Java 正解照合は #446 で追跡する。

続く実装と実測は [表示メタデータと投影](386-score-display-runtime.md) に記録した。#564 の方式は決定済みで、enable は #446 の Java 照合を引き継いだ。上表は初回の直接コマンド比較の範囲を表す。
