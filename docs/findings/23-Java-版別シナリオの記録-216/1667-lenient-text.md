# 1.20.2 までだけが受理する JSON テキストと、grass の改名（#1667）

2026-12-27、公式サーバー 1.20.2 と 1.20.4 に同じ JSON テキスト約 140 件を渡し、目的変数の表示名（コマンドの引数）とエンティティの `CustomName`（NBT の文字列）に入れて、
Java が保存し直した JSON を読んだ。保存し直した JSON は、Java がどう読んだかを表す。

- 根拠: [`versioned-grammar-lenient-text.servers.test.ts`](../../../packages/bridge/src/versioned-grammar-lenient-text.servers.test.ts)、入力 [`cases.ts`](../../../packages/bridge/src/lenient-text-1-20/cases.ts)、記録 [`java.json`](../../../packages/bridge/src/lenient-text-1-20/java.json)
- 変換器の読み方との照合は [`lenient-text-1-20.data.test.ts`](../../../packages/bridge/src/lenient-text-1-20.data.test.ts)。一致させていない入力と理由はテストの `DIFFERENT` にある

| 形 | 1.20.2 | 1.20.4 |
| --- | --- | --- |
| `"color"` が `"nocolor"`・`"reset"`・`"RED"`・`""`・`5` | 色の指定なし（親の色のまま） | 拒否 |
| `"color":"#fff"` | `#000FFF` | `#000FFF` |
| `"bold"` が `"true"`・`"TRUE"`・`[true]` | 太字 | 拒否 |
| `"bold"` が `"false"`・`"yes"`・`""` | 太字でない | 拒否 |
| `"bold":1` | **太字でない** | **太字** |
| `"text"` が `5`・`1.50`・`1e3`・`true` | 書かれたままの文字 | 拒否 |
| テキスト全体や `extra` の要素が `5`・`true` | 同上 | 拒否 |
| `translate`・`score`・`selector`・`keybind`・`nbt`・`insertion`・`font` の数値 | 文字にする | 拒否 |
| `translate` の `with` の `true` | 文字 `true` | `true` のまま保存する |
| `"interpret":"true"` | 解釈する | 解釈しない |
| 知らないか欠けた `action`、`value` のない `clickEvent`、中身のない `hoverEvent` | そのイベントだけなくなる | テキスト全体を拒否 |
| `"type":"translatable"` と `text`・`translate` の併記 | `type` を見ず `text` | `translate` |
| 書式の値が `null`（`"color":null` など） | テキスト全体を拒否 | 指定なし |
| 空の `extra`、配列でない `with`、不正な `font` | 拒否 | 拒否 |

1.20.2 も拒否するテキストを含む行があると、Java 1.20.2 は関数ごと読み込まない。

## BDS との照合

1.20.2・1.20.1 で記録したワールドを変換し、BDS 1.26.71.1 で照合した。どれも一致した。

| シナリオ | 比べたもの |
| --- | --- |
| [convert/lenient-text-1-20-2](../../../scenarios/convert/lenient-text-1-20-2.json) | 上の形を含む `tellraw`・`title`・`scoreboard objectives add`・`team add`・看板の `setblock` の後の行が動くこと。`summon`・`data modify` で付けた名前の文字 |
| [convert/renamed-grass-1-20-2](../../../scenarios/convert/renamed-grass-1-20-2.json) | `grass` の `setblock`・`fill`・`clone`・`if block`・ブロックタグ・`give`・`clear`、コンテナ・アイテム・落下ブロック・ブロック表示の NBT、マクロ行 |
| [convert/added-states-1-20-1](../../../scenarios/convert/added-states-1-20-1.json) | 1.20.2 で状態が増えた `barrier` と頭蓋骨類の `setblock`・`fill`・`if block` |

画面での色や太字の見え方は確かめていない。ブロック表示の条件は、書く側と条件の両方が `grass` のままでも成立するため、名前が直ることは `normalize-1-20-3.test.ts` と `placed-entities.test.ts` で確かめる。
