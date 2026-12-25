# 0 で割る `/=`・`%=` と値のない保持者（#1532）

2026-12-26、Java 26.3 と BDS 1.26.71.1（変換済みランタイム）で実測。
根拠は `scenarios/datapack/score-zero-divisor.json` と同名の `.java.json`。
`packages/bridge/src/runtime-context-ir.data.test.ts` は同じ Java 記録を中核へ直接照合する。

`/=` と `%=` の結果は同じ。どの形も命令は失敗し、`execute store` の success と result は 0。

| 対象 | 割る側 | 命令の後の値 |
| --- | --- | --- |
| 値なし | 0 | 対象は 0 になる。`if score … matches 0` と `scoreboard players get` が成功する |
| 7 | 0 | 対象は 7 のまま |
| 値なし | 値なし（別の保持者） | 両方が 0 になる |
| 値なし | 同じ保持者 | 0 になる |

中核は、失敗を返す前に割る側だけを 0 で作り、対象を作っていなかった。

## 再実行

```sh
npx vitest run packages/bridge/src/runtime-context-ir.data.test.ts
JE2BE_SCENARIO_IDS='["datapack/score-zero-divisor"]' npx vitest run --config vitest.servers.config.ts packages/bridge/src/scenario/scenarios.servers.test.ts
```
