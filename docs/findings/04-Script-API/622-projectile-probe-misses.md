# 進捗 PoC の矢が牛に当たらない原因（#622）

BDS 1.26.66.1、`@minecraft/server@2.12.0-beta.1.26.66-stable`、GameTest 1.0.0-beta での実測。根拠は [再現用の計測](../../../poc/advancement-triggers/projectile-stress.ts)（[テスト](../../../poc/advancement-triggers/projectile-stress.servers.test.ts)、`JE2BE_PROJECTILE_STRESS=1` で実行）と [進捗 PoC](../../../poc/advancement-triggers/probe.ts)。

## 観測

Version canary の実行 [47213800029](https://github.com/tapu18/mc-je2be-map-converter/actions/runs/47213800029) で、[進捗 PoC](../../../poc/advancement-triggers/bedrock.servers.test.ts) の `projectile` 試行に `hurt-before` / `hurt-after` が 1 件も記録されなかった。手元で修正前の牛を使って試すと、`npx vitest run --config vitest.servers.config.ts poc/advancement-triggers/`（Java の PoC と直列）の 15 回中 2 回で同じ欠落が起きた。`bedrock.servers.test.ts` の単体実行では 35 回中 0 回だった。欠落した回の 1 つでは、撃ち直した 5 発がすべて外れた。牛はほぼ静止しており（速度 0.00〜0.08 ブロック/tick）、位置は z 14.3〜15.5 だった。下の 2 つの原因は、どちらも計測を単体で動かしたときに再現した。そのため、canary の実行条件（他ファイルとの直列実行）は必要ない。単体実行と直列実行で頻度が違うかは確かめていない。canary の成果物には牛の状態が残っていないので、canary の欠落が下のどちらの原因で起きたかは確かめられない。

## 原因 1：子どもの牛

- `dimension.spawnEntity("minecraft:cow", …)` をスポーンイベントなしで呼ぶと、一部の牛が子どもで出る。直後に `minecraft:is_baby` の有無を調べた。イベントなしでは子どもが 7/100、10/100、4/40（3 回の計測）。`spawnEvent: "minecraft:entity_spawned"` では 4/100。`spawnEvent: "minecraft:spawn_adult"` と `spawnEvent: "minecraft:ageable_grow_up"` では 0/100 だった。
- 子どもの牛には、PoC と同じ撃ち方（牛の `location` の y+0.8、z−2 に矢を出し、`shoot({ x: 0, y: 0, z: 2 })`、owner はシミュレートしたプレイヤー）が当たらない。4 頭の子どもに 4 発ずつ撃ち、16 発すべてが外れた。同じ計測で成体 36 頭には 4 発すべてが +1 tick で当たった（`random` モード）。矢は牛の位置を通り過ぎた。
- 以前の [#411 の結果](../../../poc/advancement-triggers/results-bedrock.json) にある projectile の当たり（+1 tick、ダメージ 4）は成体の牛のもの。

## 原因 2：逃げる牛が足場から落ちる

- 成体で出した牛でも、当てた直後から逃げて走る。40 頭のうち 2 頭は、3 発目まで当たった後、 4 発目の前に 5〜16 の石の足場から落ちていた（y 74.37、速度 y −0.92）。4 発目はどちらも外れた（`adult` モード）。
- PoC の牛も、近接攻撃とスクリプトダメージの後に逃げている。撃つ時点の牛の位置は実行ごとに違った（x 6.6〜10.5、z 12.5〜15.5、速度 0.15〜0.21 ブロック/tick）。
- 撃つ直前に牛を元の位置へテレポートすると、40 頭すべてに 4 発すべてが +1 tick で当たった（`adult-tp` モード）。

## 対応

[probe.ts](../../../poc/advancement-triggers/probe.ts) は牛を `spawnEvent: "minecraft:spawn_adult"` で出す。`projectile` 試行では、撃つ前に同じ tick で牛を元の位置へテレポートする。期待値（[results-bedrock.json](../../../poc/advancement-triggers/results-bedrock.json)）は変えていない。この修正後、`poc/advancement-triggers/` の実機テストを続けて実行し、すべて成功した（回数は #622 の PR 本文に記録）。
