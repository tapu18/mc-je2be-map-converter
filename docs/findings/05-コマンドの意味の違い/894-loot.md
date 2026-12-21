# `loot` コマンドとルートテーブル（#894）

Java 26.3（Carpet の試験プレイヤー）と BDS 1.26.70.3 で測った。Java と BE の照合は `scenarios/datapack/loot.json`、Java の記録は `loot.java.json`。「Java のみ」と書いた節は、Java サーバーだけで試した結果で、シナリオには含まれない。実装は `packages/core/src/features/loot/` と `packages/runtime-host/src/item-command.ts`。

## 出力先ごとの結果と戻り値

`execute store result` の値は、個数でなくスタックの数。150 個の石は 64・64・22 の 3 スタック、重ならないアイテムは 1 個ずつに分かれる。

| 形 | 結果 |
| --- | --- |
| `give`（サバイバル） | 丸ごと入ったスタックだけを数える。入らない分は消え、足元に落ちない。`give` コマンドとは違う。満杯なら成功 1・結果 0 |
| `give`（クリエイティブ） | 満杯でもすべてのスタックを数える |
| `give`（対象のプレイヤーがいない） | 失敗 |
| `insert` | スロット順に、同じアイテムのスタックと空きへ入れる。同じアイテムに出会えば、それが満杯で 1 個も入らなくても 1 と数える。容器でないブロックは失敗 |
| `spawn` | 指定した座標に落とす。個数 0 のスタックも数える |
| `replace` | 名前のスロットから連番のスロットへ順に入れる。個数の引数を省くとスタックの数。スタックが足りない分のスロットは空になる |

個数が 0 以下になったスタックは空のスタックになる。`spawn` と `replace` は数え、`give` と `insert` は数えない。空のテーブルは成功 1・結果 0。

`replace entity` の連番は、`hotbar.N`=N、`inventory.N`=9+N、`weapon`=98、`weapon.offhand`=99、`armor.feet`・`legs`・`chest`・`head`=100〜103。番号がプレイヤーの 35 を超えて途切れた先は数えない。

Java のみ：`replace block` で容器の最後を越えると、入る分を入れてから「unexpected error」になり、関数の残りの行も実行されない。BE ではその行だけが失敗し、後ろの行は続く。

## 項目と抽選

- 修飾子は項目、プール、テーブルの順に適用する。`loot_table` の項目では、参照先のテーブルの修飾子が先。
- 重み 0 の項目は選ばれない。`alternatives` は最初に通った子、`sequence` は最初に通らなかった子で止まる。子が 1 つの `group` は、その子の成否を引き継ぐ。
- `bonus_rolls` と `quality` は効かない（`loot` コマンドの運は 0）。
- 条件 `survives_explosion` は真、`killed_by_player` と `match_tool` は偽。`this` は実行者で、`location_check` は実行位置を使う。

## 修飾子

- `set_custom_data` は既存の値に深く統合する。`set_components` の `custom_data` は置き換える。
- JSON で書いた `custom_data` の数値は、入る最小の型になる（1→`1b`、300→`300s`、70000→int、5e9→long、1.5→float、0.1→double、true→`1b`）。SNBT の文字列で書けば、書いた型のまま。
- `set_lore` の `append`・`insert`・`replace_all`・`replace_section` は、現在の説明文に順に適用する。

## 版による違い（Java のみ）

1.20.4、1.21.4、1.21.11、26.2、26.3 のサーバーで、同じ内容のテーブルを版ごとの書き方で試した。

| 項目 | 1.20.4 | 1.21.4〜26.2 | 26.3 |
| --- | --- | --- | --- |
| 欄の名前 | `functions`・`conditions`・`function`・`condition` | 同左 | `modifier`・`condition`・`type`。旧名は黙って無視 |
| 小数の個数・抽選回数 | 四捨五入（2.5→3） | 同左 | 切り捨て（2.5→2） |
| `loot_table` の項目の参照 | `name` | `value` | `value` |
| `set_lore` の `mode` | なし。既定は追加、`replace:true` で置き換え | 必須 | 必須 |
| `set_nbt` | 使える | 使えない | 使えない |
| 存在しないテーブルを指す `loot` | 空の結果 | 関数全体が読み込まれない | 関数全体が読み込まれない |

26.3 では、書き方の誤ったテーブル（`mode` のない `set_lore`、`type` のない `{min,max}`、存在しないテーブルの参照など）が 1 つでもあると、サーバーが起動しない。

## BE に残る差

- 重なるアイテムの `custom_data` は保存先がなく、該当する `loot` は失敗する（#980）。
- 防具立てなどの装備スロットへは `replaceitem` で書く（#1014、[実測](1014-item-slots.md)）。プレイヤーのオフハンドには、BDS は鉄の剣を受け付けず、その分が結果に数えられない。盾は入る。
- 残りの修飾子は #1012、条件とバニラのテーブルは #1013。
- 乱数の列は Java と一致しない。シナリオは、範囲と、必ず出る・決して出ないことだけを比べる。
