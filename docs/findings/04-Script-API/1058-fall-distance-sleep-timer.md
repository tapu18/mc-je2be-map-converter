# 落下距離とベッドの就寝時間（#1058）

Java 26.3（プレイヤー操作は Fabric Carpet）と BDS 1.26.70.3 を使用した。BE のランタイムは安定版 Script API 2.11.0 を使用し、検証パックがベッドを使う模擬プレイヤーの生成に GameTest を使用した。

## 落下距離

| 条件 | Java の実測 | BDS の実測 |
| --- | --- | --- |
| 型 | Java 26.3 では `fall_distance:0.0d`、`FallDistance` は欠落。Java 1.21.4 の防具立てでは `FallDistance:0.0f`、`fall_distance` は欠落 | 仮想 NBT の現行名は double、旧名は float。接地後の型付きセレクタで両方が一致した |
| 空中 | Java 26.3 の防具立てを Y=140 に召喚し、`tick freeze` から進めた。最初の移動 tick で Y=139.9215999984741、`fall_distance=0.07840000092983246d`。Y=107.87889828139565 では 32.121101558208466d | Y=150 から落ちるプレイヤーで、最初の下降時に `isFalling=true`、Y=149.92160034179688。Y=114.10504913330078 で `execute store result score` が 35 に達し、`isOnGround=false` のままスコア条件が成立した |
| 接地 | Y=90 で `0.0d` | Y=90 で `isOnGround=true`、仮想値は 0 |
| 水 | Y=121 から Y=99 の水柱へ落とした。水面上で 20.279090225696564d、Y=99.16649 に達した時点で 0 | 同じ高さの水柱で、Y=99.16650 から `isInWater=true`。直後も `isFalling=true` だったが仮想値は 0 |
| 梯子 | 同じ高さの梯子に入る tick は約 1.55442d、以降の下降は毎 tick 約 0.15d。入る前の累積は消えた | `isClimbing=true` になった tick は約 1.55442、以降は約 0.20 ブロックずつ下降。仮想値は各 tick の下降分のみ |
| 同じディメンション内の `tp` | 落下中の防具立てを空中へ動かすと、直後も直前の累積値を保持した | 落下スコア 10 のプレイヤーを空中で 2 ブロック下へ `tp` すると、直後と次の tick のスコアは 10。変位の 2 ブロックは積算から外れた |

通常の落下では BDS の Y 座標差と `getVelocity().y` の絶対値がほぼ等しかった。BDS の位置は単精度相当の刻みを持ち、Java の NBT 値との小数部分には差が出る。検証した滞空中のスコア閾値は 35。テレポートの判別には位置差と速度の差を使うため、物理移動と同程度の変位は区別できない。追跡値はロード中の同じディメンションで連続したサンプルから作る。

落下距離の読み取りはホストの積算値を使う。物理的な落下ダメージを決める BDS 内部の距離に書き込む安定版 API がないため、変更と削除は診断する。

## 就寝

| 条件 | Java 26.3 | BDS 1.26.70.3 の仮想値 |
| --- | --- | --- |
| 就寝前 | プレイヤーの `SleepTimer` は `0s`。防具立てでは欠落 | 同じ。プレイヤーの `nbt={SleepTimer:0s}` が一致 |
| 就寝開始 | `1s` から 1 tick に 1 ずつ増えた | `isSleeping=true` から数え、正の短整数になった tick で `nbt=!{SleepTimer:0s}` が一致 |
| 夜中にベッドを撤去 | 撤去直前は 13s。起きると 0s に戻った | 撤去直前は 15s。起床後 0s へ戻り、再就寝すると 1s から再開 |
| もう1人が起きていて朝を迎えない場合 | — | `isSleeping=true` の間は 100s で停止 |
| 1人で就寝し朝になる | 1〜109s を tick 関数で記録。100s を経由し、109s の次は 0s | 実測した `isSleeping` は仮想値 99s の次の tick で false。起床の tick も 100s を保持し、101〜109s を経て 0s へ戻った |

再現するには、準備済みの worktree で次を実行する。BDS の tick ごとの位置・フラグ・値は `JE2BE_MOTION_NBT_PROBE=1` を付けると表示される。

```sh
npm run build:pack
npx vitest run --config vitest.servers.config.ts packages/bridge/src/entity-motion-nbt.servers.test.ts packages/runtime-host/src/entity-motion-nbt.servers.test.ts
```

Java の水と梯子の構成は、Y=89 の床の上に `fill 18 91 8 18 99 8 water` と `fill 24 90 7 24 99 7 stone`、`fill 24 90 8 24 99 8 ladder[facing=south]` を置く。Carpet プレイヤーをそれぞれ `18.5 121 8.5`、`24.5 121 8.5` へ移動し、`data get entity <名前> Pos[1]` と `data get entity <名前> fall_distance` を繰り返して境界の前後を読む。
