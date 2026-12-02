## NBT のない summon（#449）

Java 26.3 と BDS 1.26.66.1 で、変換したコマンドブロックと関数内の委譲の両方から防具立てを召喚し、小数座標・整数座標・相対座標・ローカル座標・位置省略を照合した。`summon armor_stand 28 -60 20` は両方とも `[28.5, -60, 20.5]` となり、小数座標は指定値を保った。`execute positioned … rotated 90 0 run summon armor_stand ^ ^ ^2` の位置も一致した。`minecraft:end_crystal` を BE の `ender_crystal` に書き換えると、召喚した種類と位置が一致した。

根拠は [ネイティブのシナリオ](../../../scenarios/convert/summon.json)と[Java の記録](../../../scenarios/convert/summon.java.json)、[関数委譲のシナリオ](../../../scenarios/convert/summon-runtime.json)と[Java の記録](../../../scenarios/convert/summon-runtime.java.json)。両経路で召喚直後のセレクタによるタグ付けと最終の個体数・位置が一致し、ネイティブでは召喚の成否を使う条件付きチェーンのスコアも一致した。NBT 付き召喚はこの検証の対象外。

[書き換えの実機テスト](../../../packages/bridge/src/rewrite.servers.test.ts)では Java のエンティティ登録一覧を使い、対応する BE ID の `summon` 構文も検査した。セレクタで受理されるうち、`area_effect_cloud`・`breeze_wind_charge`・`dragon_fireball`・`ender_pearl`・`eye_of_ender`・`falling_block`・`fireball`・`fishing_bobber`・`item`・`lingering_potion`・`llama_spit`・`ominous_item_spawner`・`painting`・`player`・`shulker_bullet`・`small_fireball`・`trident`・`wither_skull`（Java ID）は BDS の召喚引数では構文エラーになった。これらは召喚の書き換えでは未対応とする。全種類の生成後の振る舞いを照合した意味ではない。
