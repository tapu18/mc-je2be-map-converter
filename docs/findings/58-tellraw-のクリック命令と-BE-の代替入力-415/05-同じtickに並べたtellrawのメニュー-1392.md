## 同じ tick に並べた `tellraw` のメニュー（#1392）

Java 26.3 と BDS 1.26.71.1 で、1つの関数が同じ tick に選択肢付きの `tellraw` を3行出すメニューを比べた。選択肢は行ごとに 1・3・2 個で、3行目は選択肢の前に見出しの文字がない。どの選択肢も `/trigger choice set <値>`。

Java はオフラインクライアントで3行のパケットを受け取り、メニューを出し直しながら6個の命令を1つずつ送った。BDS は同じパックを変換し、フォームの表示処理に渡った選択肢へ、表示の 3 tick 後に応答を注入した。

| 選んだ値 | Java | BDS（直す前） | BDS（直した後） |
| --- | ---: | ---: | ---: |
| 11（1行目） | 11 | 0 | 11 |
| 21・22・23（2行目） | 21・22・23 | 0・0・0 | 21・22・23 |
| 31・32（3行目） | 31・32 | 31・32 | 31・32 |

- 直す前は、1行ごとに表示処理が呼ばれ（3回）、最後の行への応答だけが実行された。1・2行目への応答は警告なしに捨てられた。
- 直した後は、表示処理が1回だけ呼ばれ、選択肢は `Cellar: Hint 1`、`Tower: Hint 1`〜`Tower: Hint 3`、`3: Hint 1`、`3: Hint 2` の6個になった。
- 別の tick にもう一度メニューを出した後、古いフォームへ応答しても値は変わらなかった。
- 33行・67個のメニューも1つのフォームにまとまった。直す前は33回に分かれていた。
- 67個のボタンを付けた `ActionFormData` を GameTest のプレイヤーに `show` しても、20 tick の間に拒否されなかった。実クライアントで67個を表示・選択できることは示さない。

根拠：`packages/runtime-host/src/click-menu.servers.test.ts`、入力 `packages/bridge/src/scenario/runtime-host/click.ts` の `menuDatapack`、Java の記録 `click-menu.java.json`。直す前の値は、同じテストを修正前の `click-forms.ts` で1回実行した出力。

直した後、`click-menu.servers.test.ts` と `click-forms.servers.test.ts` を続けて3回実行し、いずれも成功した。

### フォームの形

固定版の `node_modules/@minecraft/server-ui/index.d.ts` の `ActionFormData` には、ボタンの数の上限の記載がない。そのため、選択肢が多くてもページに分けず1つのフォームに並べる。

同じ型定義に `header`・`label`・`divider` があるが、使わずにボタンの文字へ行の見出しを入れた。`ActionFormResponse.selection` は「押したボタンの番号」とだけ書かれ、見出しを挟んだときの番号の数え方を、ヘッドレスでは確かめられないため。
