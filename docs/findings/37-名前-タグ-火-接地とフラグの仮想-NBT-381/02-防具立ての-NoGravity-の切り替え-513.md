## 防具立ての NoGravity の切り替え（#513）

BDS 1.26.66.1 と Java 26.3 で、既存の防具立ての重力を召喚後に切り替えられるかを調べた。根拠は [armor-stand-gravity の実機テスト](../../../poc/armor-stand-gravity/armor-stand-gravity.servers.test.ts) と [results.json](../../../poc/armor-stand-gravity/results.json)、変換後の照合は [entity-nbt-fields](../../../scenarios/datapack/entity-nbt-fields.json) と [entity-initial-state](../../../scenarios/datapack/entity-initial-state.json) のシナリオ。

- 固定版 BDS のバニラ定義（`behavior_packs/vanilla/__brarchive/entities.brarchive`）の `minecraft:armor_stand` は、`components` に `minecraft:physics: {}` を持ち、`component_groups` がなく `events` は空だった。バニラの定義のままでは `triggerEvent` で重力を変える手段がない。
- ビヘイビアーパックで `minecraft:armor_stand` を上書きし、バニラの成分に2つの成分グループ（`minecraft:physics` の `has_gravity: false` と `{}`）と、一方を外して他方を足す2つのイベントを加えた。BDS は上書きを読み込み、`family` の追加も効いた。
  - 床に立つ既存の防具立てにイベントを送ってから y=100 へテレポートすると、40 tick 後も y=100 のままだった。対照の防具立ては y=90 の床まで落ちた。`summon armor_stand … je2be:no_gravity_add` の召喚イベントでも同じく止まった。
  - 重力ありのグループへ戻すと、Java で `NoGravity` を外したときと同じ y の列（100、100、99.9216、99.7664、99.2315、96.6537、90）で床に落ちた。
  - 重力なしの状態は BDS の再起動後も保たれ、再起動後に重力ありへ戻すと同じ列で落ちた。
  - 上書きの前後で、頭装備、体力 6、名前は保たれた。
- 落下中に重力をなくした場合の速度は版で異なる。Java は `NoGravity:1b` を書いた時点の y で止まった。BDS はイベントだけでは 1 tick あたり約 0.155 下がり続けた。イベントの直後に `clearVelocity()` を呼ぶと、その時点の y で止まった。
- Java の防具立ては、重力ありのとき `NoGravity` パスを持たない。新しく置いた防具立てと、`data remove … NoGravity` 後の `execute if data entity … NoGravity` はどちらも 0 だった（entity-nbt-fields の `#gravity_path`・`#gravity_removed_path`）。

変換後のワールドはこの上書き（`packages/runtime-host/pack/entities/armor_stand.json`）を初期化パックに入れる。ランタイムは防具立ての `NoGravity` を動的プロパティに持ち、書き込み時にイベントを送り、重力をなくすときは `clearVelocity()` を呼ぶ。BDS の変換後ランタイムでは次が Java の記録と一致した。

- `data merge entity … {NoGravity:1b}` の後の `execute if data entity … {NoGravity:1b}` と `@e[type=armor_stand,nbt={NoGravity:1b}]`（ともに 1）。`data remove` の後の同じセレクタ（0）。
- 床の上 5 ブロックへテレポートしてから 10 tick 後の `Pos[1]`（95.0）、`NoGravity` を外してから 40 tick 後の `Pos[1]`（90.0）。
- 保存済みの防具立てと `summon` した防具立ての `NoGravity:1b`。空中に置いて 40 tick 後も同じ y にあり、`NoGravity` を 1 と読んだ（entity-initial-state）。

制約は次のとおり。

- 上書きはバニラの防具立ての定義を置き換える。固定版の BDS とは成分が一致することを `keeps the product armor stand override …` のテストで確かめている。BE の版上げで防具立ての定義が変わった場合は、上書きを作り直す必要がある。同じ `minecraft:armor_stand` を上書きする別のパックと同時に使った場合の動作は確かめていない。
- 防具立て以外の種類の `NoGravity` は、引き続き理由を付けて診断する。
