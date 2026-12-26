# ファイル名が拡張子だけのデータパックの資源（#1637）

Java は、`data/t/function/.mcfunction` のようにファイル名が拡張子だけのファイルも読み込み、パスが空の ID（`t:`）を付ける。Java 1.20.5 と 26.3 の両方で、読み込みのエラーは出ない。

## Java の結果

| 種類 | ファイル（26.3。1.20.5 は複数形のディレクトリ） | 使い方 | 1.20.5 | 26.3 |
| --- | --- | --- | --- | --- |
| 関数 | `function/.mcfunction`・`function/sub/.mcfunction` | `tick` タグの値、`function`、`execute if function`、`schedule`、マクロで作った ID | 動く | 動く |
| 関数タグ | `tags/function/.json` | `function #t:`、入れ子のタグの値、`execute if function`、`schedule` | 動く | 動く |
| predicate | `predicate/.json` | `execute if predicate e:` | 動く | 動く |
| ルートテーブル | `loot_table/.json` | `loot … loot e:` | 動く | 動く |
| 進捗 | `advancement/.json` | 1.20.5 は読み込んだ件数が 1 増える。26.3 は `advancement grant` と報酬の関数も動く | 読み込む | 動く |
| レシピ | `recipe/.json` | 1.20.5 は読み込んだ件数が 1 増える。26.3 は `recipe give` が成功する | 読み込む | 動く |
| エンティティ種別・ブロック・アイテムのタグ | `tags/entity_type/.json` など | `type=#e:`、`if block … #e:`、`if items … #e:` | 動く | 動く |
| 構造物 | `structure/.nbt` | `place template e:` | 動く | 動く |

1.20.5 の進捗とレシピは、読み込みの件数だけを確かめた。

## 変換での扱い

- 変換器は上のすべてを同じ ID で読む。別の定義からの参照（predicate の参照、入れ子のルートテーブルとタグ、`LootTable`、進捗の報酬と親）でも空のパスを通す。Tier3 の書き直しの対象にもできる
- 変換後の BDS 1.26.71.1 の結果は、下のシナリオで Java の記録と一致する。アイテムのタグは対象に入れていない
- BE のレシピの ID も `e:` の形で使え、`recipe give`・`take` の成功数は Java と同じになる

## 根拠

- シナリオ `datapack/empty-path`（関数と関数タグ。26.3 と 1.20.5 の記録は同じ値）、`datapack/empty-path-resources`（ほかの種類、26.3）
- [`packages/bridge/src/empty-path.servers.test.ts`](../../../packages/bridge/src/empty-path.servers.test.ts)、記録 [`empty-path.java.json`](../../../packages/bridge/src/empty-path.java.json)
