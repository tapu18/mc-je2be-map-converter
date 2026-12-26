# 1.20.2 より前だけが読む JSON の値の型（#1682）

2026-12-27、公式サーバー 1.20・1.20.1・1.20.2・1.20.3 に同じ自作パックを入れて実測した。1.20 と 1.20.1 は全項目が一致し、1.20.2 と 1.20.3 の違いは空の `requirements` と説明文（Lore）の保存形だけだった。

- 根拠: [`versioned-grammar-loose-json.servers.test.ts`](../../../packages/bridge/src/versioned-grammar-loose-json.servers.test.ts)、入力 [`cases.ts`](../../../packages/bridge/src/loose-json/cases.ts)、記録 [`java.json`](../../../packages/bridge/src/loose-json/java.json)
- 変換器との照合: [`loose-json.data.test.ts`](../../../packages/bridge/src/loose-json.data.test.ts)

## predicate

| 形 | 1.20・1.20.1 | 1.20.2・1.20.3 |
| --- | --- | --- |
| `state` の数値・真偽値（`7`、`false`） | 文字列（`"7"`、`"false"`）と同じ | 読み込まない |
| `state` の範囲の数値（`{"min": 5, "max": 7}`） | 文字列の範囲と同じ | 読み込まない |
| `state` の範囲で、その状態にない値（`moisture` の `"max": 9`） | 一致しない | 数値なので読み込まない |
| `flags` の文字列 | `"true"`・`"TRUE"` は `true`、ほかは `false` | 読み込まない |
| `flags` の数値 | `1` も `0` も `false` | `1` は `true`、`0` は `false` |
| `entity_scores`・`value_check`・`time_check` の範囲が整数の文字列（`"3"`） | その値ちょうど | 読み込まない |
| `entity_scores` の `"3.7"`・`"x"`・`{"min": "3"}` | 読み込まない | 読み込まない |
| `type_specific` に `type` がない（`{}`、`{"gamemode": "creative"}`） | 条件なし | 読み込まない |
| `type_specific: null` | 条件なし | 条件なし |

`time_check` の文字列は `"-1"` が不成立になることだけを見た。

## ルートテーブル

`set_count`・`set_enchantments`・`set_damage` の `add` と、`set_lore` の `replace` は同じ結果だった。

| 値 | 1.20・1.20.1 | 1.20.2・1.20.3 |
| --- | --- | --- |
| `"true"`・`"TRUE"` | `true` | `false` |
| `"false"`・`"yes"`・`0` | `false` | `false` |
| `1` | `false` | `true` |

## 進捗の空の `requirements`

基準 a・b を持つ進捗を、参加させたプレイヤーに `advancement grant … only` で 1 つずつ達成させた。

| `requirements` | a だけ | a と b | b だけ（a を取り消し） |
| --- | --- | --- | --- |
| なし | 未達成 | 達成 | 未達成 |
| `[["a", "b"]]` | 達成 | 達成 | 達成 |
| `[]`（1.20〜1.20.2） | 未達成 | 達成 | 未達成 |

`[]` は省いたときと同じで、全基準が必要。1.20.3 は読み込まない。

プレイヤーは、ログインだけをする最小のクライアント（[`player.ts`](../../../packages/bridge/src/loose-json/player.ts)）で参加させた。生存確認に答えないため、長い測定には使えない。
