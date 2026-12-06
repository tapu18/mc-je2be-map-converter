# tellraw のクリック変換と選択後の状態（#416）

固定版 Java 26.3 と BDS 1.26.66.1 で比較した。根拠は `packages/runtime-host/src/click-forms.servers.test.ts`、共有入力 `packages/bridge/src/scenario/runtime-host/click.ts`、Java の記録 `click-forms.java.json`。

## Java と BDS の比較

Java は #415 のオフラインクライアントを使い、実際に受信した tellraw パケットの命令をサーバーへ返した。BDS は同じデータパックを `collectDatapacks` で変換し、実ランタイムのフォーム表示に渡した Promise に選択応答を注入した。比較列は本人の trigger 値・本人の clicked スコア・表示関数内で増やす #offers スコア・移動先の金ブロック／ダイヤモンドブロックの存否。

- 非OPの `trigger choice add 3` は3になり、再表示して選んでも有効化を消費済みなので3のまま。
- 非OPの `function` と `execute as @s run trigger …` は状態を変えない。後者の末尾が trigger でも入口の execute に権限が必要。
- OPで function のフォームを表示後に本人を移動すると、関数内の `@s` のスコアは10になり、相対位置の金ブロックは移動先に置かれた。
- `execute at @s run setblock …` は同じ場所をダイヤモンドに置き換えた。OPの execute で包んだ trigger は8になった。
- 表示前に同じ関数で増やした #offers は、各観測で1から7まで増え、チャット表示前のスコア投影で失われなかった。
- BDS の取消、範囲外の番号、後の表示に置き換えられた応答は本人の clicked を変えず、受信者でないプレイヤーにも反映しなかった。

GameTest のプレイヤーに実際の `ActionFormData.show` も呼んだが、この比較の選択入力は注入したもの。描画されたフォームを人がクリックしたことや、実クライアントの応答時間を測ったことは意味しない。実クライアントの描画・操作確認は #590 に引き継いだ。

## 保存された trigger

Java で `scoreboard players enable` の直後に保存・読込みした有効なスコアは `Locked` フィールドを省略した。`readScoreboard` の `enabled` に本人が入ることを同じ実機テストで検証する。BE では trigger objective と有効化済み保持者を保存し、消費後の再起動でも再実行できないことを `click-text.data.test.ts` で確認する。

## 再実行

```sh
npm run test:servers -- packages/runtime-host/src/click-forms.servers.test.ts
```

Java の正解を取り直すときだけ `JE2BE_RECORD=1` を付ける。非OPとOPの差、移動前後の差、表示関数のスコアの差を同時に比べる。

この新しい実機比較を3回実行し、いずれも成功した。関連するテキスト・保持者・ホスト委譲・永続化・バンドルの既存実機テストも6ファイル11件成功した。
