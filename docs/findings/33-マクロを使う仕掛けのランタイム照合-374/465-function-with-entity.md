## function … with entity の仮想 NBT 読み出し（#465）

BDS 1.26.66.1 で、[gimmick-quest](../../../scenarios/datapack/gimmick-quest.json) の `function m2:quest/bonus with entity @e[type=minecraft:marker,tag=q_board,limit=1] data.quest` が Java 26.3 と一致した。knownDiffs なしで `scores.quest`・`storage.m2:quest` の全項目が一致し（`completeMatch: true`）、Java・BE のテストが3回続けて通った（2026-12-05、`packages/bridge/src/scenario/scenarios.servers.test.ts` の `scenario datapack/gimmick-quest`、#465 のコミット）。

- 変換器は Java のマーカーを `je2be:marker` として置き、`data` を個体の動的プロパティに保存する（#500）。ランタイムは `function … with entity` の引数を `data get entity` と同じ仮想 NBT 層（#345）から読む。マーカーの `data` はホストの `readEntityField` から返る
- パスのない読み出し（エンティティの NBT 全体）と、仮想 NBT 層にないパスは、引数を読まずに `unsupported entity NBT: …` で失敗し、理由を診断に出す。フェイクホストでの確認は `packages/runtime-host/src/macro.data.test.ts` の `reads function entity arguments through the virtual NBT layer …`
