# 同じ種類のブロックで上書きしたときに残るデータ（#1199）

Java 26.3 と BDS 1.26.70.3、`@minecraft/server` 2.11.0 で 2026-12-24 に測った。根拠は [sign-overwrite.servers.test.ts](../../../packages/runtime-host/src/sign-overwrite.servers.test.ts)。

## 看板

文字を入れた看板を、NBT のない同じ種類の看板で上書きした。

| 操作 | Java の文字 | BDS の文字 |
| --- | --- | --- |
| `setblock`（同じ状態） | 残る（命令は失敗） | 残る（成功数 0） |
| `setblock`・`fill`（向きだけ違う） | 残る | 残る |
| `setblock … destroy`・`fill … destroy` | 消える | 消える |
| 文字のない看板の `clone` | 消える | 消える |
| 文字のない看板の `structure load` | 測っていない | 消える |

クリック命令は文字と同じブロックエンティティにあるので、ランタイムの登録も同じ条件で残し、消す。BDS の擬似プレイヤーで、文字が残る看板だけ登録が残ることを確かめた。

## まだ開いていない容器の `LootTable`（Java）

| 操作 | 結果 |
| --- | --- |
| 同じ種類への `setblock`・`fill`（向きが違う場合も） | `LootTable` が残る |
| `setblock … destroy`、`Items` 付きの `setblock`、空の樽の `clone` | `LootTable` は消える |
| `LootTable` を持つ樽の `clone` | 写した先も `LootTable` を持つ |
| `data modify … Items append`・`set`、`data merge {Items:[…]}` | 命令は成功するが、`LootTable` が残り、書いた `Items` は失われる |
| `data remove … LootTable` | `LootTable` は消え、`Items:[]` になる |

`LootTable` がある間、`data get` に `Items` は出ない。
