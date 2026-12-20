### `bossbar` の成否・結果値・保存と、BE での表示（#949）

Java 26.3（Carpet の擬似プレイヤー 1 人）で記録し、BDS（版は `tools/servers.json`）のランタイムの結果と照合した。根拠は `scenarios/datapack/bossbar`・`scenarios/datapack/bossbar-restart`・`scenarios/convert/bossbar-chain`。「手元の記録」と書いた項目は、同じ Java 26.3 を RCON で操作して確かめた値で、シナリオには入っていない。

#### 成否と結果値

| 形 | 成功したときの結果値 | 失敗する条件 |
| --- | --- | --- |
| `add` | 追加後のバーの数 | 同じ ID がある |
| `remove` | 削除後のバーの数 | ID がない |
| `list` | バーの数（0 でも成功） | — |
| `get value`・`get max` | その値 | ID がない |
| `get visible` | 表示なら 1、非表示なら 0（0 でも成功） | ID がない |
| `get players` | 登録したプレイヤーのうちオンラインの人数 | ID がない |
| `set value`・`set max` | 設定した値 | 今と同じ値、ID がない |
| `set name`・`color`・`style`・`visible` | 0 | 今と同じ値、ID がない |
| `set players` | 選んだ人数（0 人でも成功） | 登録と同じ集合、ID がない |

- 追加した直後は値 0、最大値 100、白、`progress`、表示、プレイヤーなし。値は最大値を超えてもそのまま保存する
- `set name` は、スコア・セレクタ・`nbt` の成分を実行時の値に置き換えてから比べる。`{"text":"x"}` と `"x"` は同じ、`"bold":false` を足したものは別、セレクタで得た `Probe` と文字の `"Probe"` は別になる。スコアの対象が 2 体に当たる名前は失敗する
- `set players` は誰も選ばなくてもエラーにならない
- `execute store (result|success) bossbar <id> (value|max)` は `set` の範囲の制限を受けず、0 や負の最大値も入る。命令が失敗すると 0 を書く。ID がなければ後ろの命令を実行しない。命令の中でバーを削除して作り直した場合、新しいバーには書かない
- 登録したプレイヤーは、退出しても再起動しても残る。退出中は `get players` が 0 になり、戻ると 1 になる。退出した人だけが登録されたバーに `set players @a`（0 人）を実行すると、変更として成功し 0 を返す（手元の記録）

#### 保存形式

Java 26.3 は `data/minecraft/custom_boss_events.dat` の `data` に、ID ごとの `Name`・`Value`・`Max`・`Visible`・`Color`・`Overlay`・`Players`（UUID の配列）を保存し、初期値と同じ項目を省く。ただし `Visible` の省略は非表示を表す（手元の記録）。ランタイムはこの形に合わせてバーごとに保存する（`packages/core/src/features/bossbar/state.ts`）。`Players` だけは、ランタイムがプレイヤーを名前で識別するため名前の一覧にする。

#### BE での表示

固定版 `@minecraft/server` の型定義にボスバーの API はなく、BE に `bossbar` コマンドもない（#359）。ランタイムは、バーの名前と `█` の並びをアクションバー（`ScreenDisplay.setActionBar`）に出す。

- 再現する：名前の文字と 16 色、値と最大値の比（`progress` は 20 等分、`notched_N` は N 等分）、バーの色、表示の有無、対象のプレイヤー。複数のバーは縦に並べる
- 再現しない：画面上部の位置、ゲージの絵、`darken_screen` などコマンドで設定できない項目
- アクションバーは 1 つしかないので、変換したコマンドが `title … actionbar` を出したら 60 tick はボスバーを出さない。毎 tick 出すマップではボスバーは見えない。BE のコマンドのまま動くコマンドブロックの `title … actionbar` はランタイムから見えず、次の更新（最長 20 tick 後）で上書きする

`packages/runtime-host/src/bossbars.servers.test.ts`（模擬プレイヤー 2 人）で、BDS が受け取る文字列を確かめた。対象のプレイヤーだけに 20 tick ごとに送り、変換した `title … actionbar` の後は送らず、非表示にすると 1 回だけ空の文字で消す。空の一覧 `{"rawtext":[]}` を `setActionBar` に渡すと BDS は `RawMessageError` を投げるため、消すときは空文字の要素を 1 つ送る。

変換レポートには、`bossbar add` の行ごとに `DP_BOSSBAR_DISPLAY`（関数）・`CMD_BOSSBAR_DISPLAY`（コマンドブロック）を出す。実クライアントでの見え方は確かめていない。
