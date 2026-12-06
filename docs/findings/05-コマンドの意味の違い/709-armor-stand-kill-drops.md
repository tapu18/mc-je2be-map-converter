## 装備付きの防具立ての kill で落ちるもの（#709）

### 実測

シナリオ [`datapack/kill-equipment-drops`](../../../scenarios/datapack/kill-equipment-drops.json) で、装備付きの防具立て4体（保存済み1、召喚3。兜・胸当て・ブーツ・棒・盾）と装備なしの1体を `kill` し、10 tick 後に `minecraft:item` を数えた。

| | Java 26.3 | BDS 1.26.66.1（修正前のランタイム、e606ea6） | BDS 1.26.66.1（修正後） |
| --- | --- | --- | --- |
| 落ちたアイテム `#items` | 0（[記録](../../../scenarios/datapack/kill-equipment-drops.java.json)） | 7 | 0 |
| 各 `kill` の結果、残った防具立て | 各1、`keep` の1体だけ | Java と同じ | Java と同じ |

- 修正前の BE で落ちた7個は、装備の数（2＋2＋2＋1）と同じ。装備のない防具立ては何も落とさなかった。防具立て自体のアイテムは落ちない。
- BE へ委譲した `kill @e[…]`、ランタイムで選ぶ `kill @e[…,nbt=…]`、`execute as … run kill @s` のどれでも落ちた。どれも BE の `kill` を実行していた。

### 対処

ランタイムのホストは、委譲する `kill` のうち防具立てを選びうるもの（`type=` が防具立て以外に限られない、`@a`・`@p`・プレイヤー名でない）を、BE の選択で対象に一時タグを付けてから1体ずつ消す。防具立ては `Entity.remove()` で消し、ほかの種類は従来どおり `kill @s` を実行する。ランタイムで選ぶ `kill`（#690）も同じ消し方を使う。実装は `packages/runtime-host/src/kill.ts`。修正後は上の表のとおり Java と一致した。

代表マップ区画4の実機テスト（`packages/bridge/src/representative-map/entities.servers.test.ts`）は、修正後に6回続けて通過し、毎回 41/41 のチェックポイントが Java と一致した（#690 の時点では9回中1回、基準の検査に失敗していた。その原因が兜のアイテムだったかは確かめていない）。

### 範囲外

- BE のコマンドブロックにそのまま残る `kill`（ネイティブのチェーン）は BE の `kill` のまま実行する。そこで装備が落ちるかは確かめていない（#741）。
- 防具立て以外の装備を持つ種類は Java だけ記録した（[シナリオ](../../../scenarios/datapack/kill-mob-equipment-drops.json)、[記録](../../../scenarios/datapack/kill-mob-equipment-drops.java.json)、3回同じ値）。死亡時のルートテーブルを空にすると、ゾンビは `drop_chances` 0 で 0 個、2.0 で 2 個（種類は数えていない）、鞍を付けた馬は 0 個、口にくわえた狐と手に持つアレイは各 1 個を落とした。BE との比較は #742。
- 乗り物の `kill` で落ちるものは比べていない。
