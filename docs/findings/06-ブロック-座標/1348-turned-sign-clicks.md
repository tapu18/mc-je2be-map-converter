# コマンドで向きを変えた看板のクリック（#1348）

Java 26.3 と BDS 1.26.70.3 で 2026-12-24 に測った。根拠は [sign-turn.servers.test.ts](../../../packages/runtime-host/src/sign-turn.servers.test.ts)。Java のワールドに表と裏で違う命令を持つ看板を置き、押した後、データパックの関数の `setblock`・`fill` で向きだけを変えて、もう一度押した。BDS では、そのワールドを Chunker と変換器で変換し、変換した関数で向きを変えて、擬似プレイヤーで押した。

| 看板 | 変更 | 押す人の位置 | Java で動く面（前 → 後） |
| --- | --- | --- | --- |
| 立て看板 | `rotation` 0 → 8 | 南 | 表 → 裏 |
| 立て看板 | `rotation` 8 → 0 | 南 | 裏 → 表 |
| 壁看板 | `facing` 南 → 北 | 南 | 表 → 裏 |
| 壁看板 | `facing` 北 → 南 | 東の横、ブロックの北端から 0.3 | 表 → 表 |
| 吊り看板（`attached=false`） | `rotation` 0 → 8 | 南 | 表 → 裏 |
| 吊り看板（`attached=true`） | `rotation` 8 → 1 | 南 | 裏 → 表 |
| 壁付きの吊り看板 | `facing` 南 → 北 | 南 | 表 → 裏 |

- 表裏は、押した時点のブロックの向きで決まる。壁看板の横から押した行は、向きだけでなく、看板の板の中心の位置も今の向きに従うことを示す。
- BDS でも、クリック時のブロック状態から向きを求めると、すべての行が Java と一致した。
- 向きを変えない吊り看板（`attached=false` の `rotation` 3 と 8、`attached=true` の `rotation` 3）も一致した。

## BE の吊り看板の状態

Chunker 1.21.0 の出力と、変換したコマンドの配置で、意味を持つ状態は同じだった。

| `hanging` | 向きを持つ状態 | 向きに使えない状態 |
| --- | --- | --- |
| `true` | `ground_sign_direction` | `facing_direction`（`rotation` 3 は、Chunker の出力では 3） |
| `false` | `facing_direction` | `ground_sign_direction`（`facing` 南の壁付きは、Chunker の出力では 3） |
