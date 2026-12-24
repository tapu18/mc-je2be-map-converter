# プレイヤーがいる間、ワールドスポーン周辺のエンティティはアンロードされない（#1332）

BDS 1.26.71.1。`poc/entity-age` の `unload()` が CI で失敗した原因を調べた。

## CI の失敗

[run 51328539719](https://github.com/tapu18/silkport/actions/runs/51328539719) と [run 51422526044](https://github.com/tapu18/silkport/actions/runs/51422526044/attempts/1) の `servers / mixed-17` で、初回と再試行の計4回とも同じ結果だった。(200, 200) の ticking area を外してから約 1900 tick 待っても、`isChunkLoaded` は false なのにアイテムは有効なままで、`beforeEvents.entityRemove` も来なかった。

## 実測

常設の ticking area は x・z とも 0〜31。`level.dat` の `SpawnX`・`SpawnZ` を書き換えたワールドで、z=200.5、x=200.5 から 16 ブロックおきの9チャンクに小さな ticking area を置き、アイテムを1個ずつ出してから外し、60 tick 見た。模擬プレイヤーは (24.5, -59, 8.5) に出した。各条件1回。

| ワールドスポーン（x, z） | プレイヤーなし | プレイヤーあり | プレイヤーの切断後 |
| --- | --- | --- | --- |
| 23, -33（手元の雛形） | 9個とも 2 tick で無効 | 9個とも 2 tick で無効 | 9個とも 2 tick で無効 |
| 200, 200 | 同じ | x が 0〜7 チャンク先の8個は有効なまま、8 チャンク先は 2 tick で無効 | 同じ |
| 104, 104 | 同じ | x が 0〜1 チャンク先（スポーンから x 方向に 6〜7 チャンク）の2個は有効なまま、残りは 2 tick で無効 | 同じ |

- 有効なまま残った個体のチャンクも、2 tick 後には `isChunkLoaded` が false になった。**`isChunkLoaded` が false でも、エンティティがアンロードされたとは言えない。**
- 常設の ticking area の近くでも、プレイヤーの有無によらず同じ状態になった。チャンク x=1 で終わる範囲から数えて 5・7 チャンク先の個体は 120 tick 後も有効で、9 チャンク以上先の個体は 1〜2 tick で無効になった。
- 検証ブリッジの雛形ワールド（`je2be-template`）は、サーバーを用意した環境ごとに BDS が作る。スポーンの位置はそのときに決まり、同じ環境では再試行しても変わらない。

## テストの対策

`poc/entity-age/probe.ts` は、模擬プレイヤーを出す前に `world.setDefaultSpawnLocation` でスポーンを (8, -60, 8) に固定する。待ち時間を延ばしても、`isChunkLoaded` を待っても直らない。

スポーンを (200, 200) にしたワールドで `quick` と `unload` を続けて動かし、修正の前後を比べた（各1回）。

| 版 | `unload` の行 | `reload` の行 |
| --- | --- | --- |
| 修正前 | `gone: 2000`、`valid: true`、`chunk: false`、`removed: null`（CI の失敗と同じ値） | `back: 2400`、`saved: null` |
| 修正後 | `gone: 102`、`valid: false`、`chunk: false`、`beforeEvents.entityRemove` も発生 | `back: 505`、アンロード時に書いた値が残る |
