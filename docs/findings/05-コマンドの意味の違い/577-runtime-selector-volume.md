# ランタイムの dx/dy/dz 範囲選択（#577）

対象: Java 26.3、BDS 1.26.66.1、製品の安定版 `@minecraft/server` 2.11.0。
根拠: `scenarios/datapack/selector-volume.json` と同名の `.java.json`、
`packages/bridge/src/representative-map/advancements.servers.test.ts`、`advancements.bedrock.json`。

## Java の選択箱と当たり判定

- `x=10,y=-59,z=10,dx=1,dy=1,dz=1` と `x=11,y=-58,z=11,dx=-1,dy=-1,dz=-1` の一致数はともに9。
- `dx=0,dy=0,dz=0` は幅・高さ・奥行き1の箱を作る。`dx=0` だけの指定も同じ箱で、一致数は6。
- 幅2・高さ2の interaction を境界に接する位置（X=9.0/12.0、Y=-61/-58、Z=12.0）に置くと選択されない。
  半ブロック重ねた位置では、中心が箱の外でも選択される。整数 X/Z の summon は中心補正が入るので、接触点の X/Z は小数表記に固定した。
- 小数の `x=10.25,z=10.25,dx=0.25,dz=0.25` の一致数は8。
- プレイヤーの X=9.75 は `x=10,y=80,z=10,dx=0` に一致し、X=9.5 は一致しない。`dy=0` 単独、`dz=0` 単独でも選択できる。
- 同座標の Overworld/Nether の marker は、無条件の `@e` では2体、範囲付きでは実行ディメンションの1体になる。
  両方を実行者にして `in the_end positioned 10.0 80.0 10.0 as @s[dx=0]` を評価すると2体とも一致する。

中核は軸ごとに `[origin + min(delta, 0), origin + max(delta, 0) + 1]` の箱を作り、
各軸で `entity.max > box.min && entity.min < box.max` を判定する。
BDS ホストは `Entity.getAABB()` の center/extent から現在の衝突範囲を渡す。
衝突範囲を提供しないフェイクホストでは、範囲選択を失敗として返す。
両版の範囲シナリオはスコアが一致した。Nether は観測用 tickingarea で明示的に読み込む。
試験プレイヤーの Nether 移動後も marker の生成が `LocationInUnloadedChunkError` になることを実測したため、プレイヤーの移動を読み込みの代わりにしない。

## 代表マップ進捗区画

変換した2本のボタン起動チェーンが `@a[x=12,y=-57,z=30,dx=10,dy=3,dz=20]` を評価できる。
Java と BDS の flag/rewards は次のとおり一致した。

| チェックポイント | flag | rewards |
| --- | --- | --- |
| granted | 1 | 1 |
| grant-repeat | 1 | 1 |
| revoked | 0 | 1 |
| regranted | 1 | 2 |

後半の使用・消費・interaction 入力に関する差分は記録に残っており、この検証を通しプレイ確認とはしない。
