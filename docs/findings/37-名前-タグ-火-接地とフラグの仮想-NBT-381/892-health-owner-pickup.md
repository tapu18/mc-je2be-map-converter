## 体力・無敵・所有者・拾得遅延の仮想 NBT（#892）

Java 26.3 の [entity-nbt-general の正解](../../../scenarios/datapack/entity-nbt-general.java.json)と、BDS 1.26.66.1 で動かした変換済みワールドを比べ、既知の差分なしで一致した。BE 側の手段は [entity-data-fields の PoC](../../../poc/entity-data-fields/entity-data-fields.servers.test.ts)（[結果](../../../poc/entity-data-fields/results.json)）で測った。

### Java 26.3 と BDS の両方で確かめたこと

| キー | 結果 |
| --- | --- |
| `Health` | 牛で 10。`7.3f` は小数のまま読み返せる。int の `5` は `5.0f` になる。最大値を超えると最大値に収まり、削除すると最大値に戻る。`execute store result entity … Health float 0.5` も一致。矢に書くと成功するが、値は現れない |
| `Health:0f` | 書いた直後から `@e` に選ばれず、30 tick 後には個体がない |
| `Invulnerable` | 牛の初期値は 0。1 の間は `instant_damage` を受けても 10 のまま、0 に戻すと 4 に減った。1 でも `kill` で死ぬ |
| `Owner`（矢） | 別の個体の `UUID` を書くと `execute on origin` がその個体を選ぶ。矢から矢へのコピーも同じ。存在しない UUID は値だけ残る。`"x"` を書くと成功して消える |
| `Owner`（オオカミ） | 自分自身の UUID を書くと飼い慣らされ、`execute on owner` が自分を選ぶ。プレイヤーの UUID を書くとプレイヤーを選ぶ |
| `Owner`（牛） | 成功するが、値は現れない |
| `Thrower`（落下アイテム） | `execute on origin` が書いた個体を選ぶ。削除で消える |
| `PickupDelay` | `32767s` の間は重なったプレイヤーが 20 tick 拾わず、値も減らない。`0s` にすると 5 tick 以内に拾う |
| 無敵の例外（Java だけ） | Java 26.3 で `Invulnerable:1b` の牛に `damage` を使うと、`out_of_world`・`generic_kill` と、クリエイティブのプレイヤーによる `player_attack` だけが通った。`mob_attack`・`explosion`・サバイバルのプレイヤーの `player_attack` は拒否された（手動の確認。BDS でのクリエイティブの攻撃は照合していない） |
| 同じ値の再書き込み | 上のどのキーでも「変更なし」で失敗する |

### BDS で測った手段と制約

- 体力コンポーネントの `setCurrentValue` は小数を受け付け、範囲外の値では例外を投げた。0 にした mob は体力 0 のまま 10〜40 tick 残ってから消えた。防具立ては次の tick に消えた。
- 防具立ての体力は BDS で 6、Java で 20。値が対応しないため、防具立ての `Health` は診断する。
- `beforeEvents.entityHurt` の取り消しは、牛とゾンビで、攻撃・奈落・炎・爆発・`kill()` のすべてを防いだ。トロッコ・チェスト付きトロッコ・ボート・エンドクリスタルではイベントが出なかった。防具立ては炎のときだけ出て、爆発と `kill()` では出ずに消えた。これらの `Invulnerable` は診断する。
- 矢と雪玉の `owner` には、mob・プレイヤー・自分自身・`undefined` を書けた。打ち上げ花火には投射物のコンポーネントがなかった。
- オオカミ・ネコ・オウムは `tame(player)` でプレイヤーのものになり、`minecraft:on_tame` イベントで所有者なしの飼い慣らしになった。飼い慣らした後は `minecraft:tameable` がなく、所有者の変更と解除はできない。ウマには `minecraft:tameable` がなかった。
- `spawnItem` で出したアイテムは 1 tick で拾われた。`beforeEvents.entityItemPickup` を取り消す間は毎 tick 拾おうとし、取り消しをやめた次の tick に拾った。
- `spawnItem` で出したアイテムは 6000 tick で消えた。

### 理由付きで診断するもの

| キー | 理由 |
| --- | --- |
| `Age` | 落下アイテムの経過時間と、幼体が育つまでの残り時間を読み書きする口が Script API にない。代わりの方式は #970 で調べる |
| `pose` | BE に `mannequin` がない |
| `Pose` | 防具立ての関節の角度を Script API で扱えない |
| `NoAI` | 既存の個体の AI を止める汎用の手段がない（[#381 の記録](01-名前-タグ-火-接地とフラグの仮想-NBT-381.md)） |

`PickupDelay` を短くしても、BE 固有の拾得遅延は残る。試験プレイヤーが捨てたアイテムは 41 tick 目に初めて拾得イベントが出た。この遅延を読む口はなく、ランタイムが書いた後の値だけを返す。
