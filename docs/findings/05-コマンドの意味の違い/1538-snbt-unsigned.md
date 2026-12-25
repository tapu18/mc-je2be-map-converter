# SNBT の符号なしの整数（#1538）

2026-12-26、Java 26.3 と BDS（変換済みランタイム）で実測。
根拠は `scenarios/datapack/snbt-unsigned.json` と同名の `.java.json`。
`packages/bridge/src/runtime-storage-ir.data.test.ts` は同じ Java 記録を中核へ直接照合する。

Java は、符号なしとして読んだ整数を、同じビット列の符号ありの値で持つ。

| 書き方 | Java の値 |
| --- | --- |
| `255ub`・`128ub`・`127ub` | -1・-128・127（byte） |
| `65535us`・`32768us` | -1・-32768（short） |
| `4294967295ui`・`2147483648ui` | -1・-2147483648（int） |
| `18446744073709551615ul`・`9223372036854775808ul` | -1・-9223372036854775808（long） |
| `0xFFub`・`0xFFFFs`・`0xFFFFFFFF`・`0xFFFFFFFFFFFFFFFFL`・`0b11111111b` | -1 |
| `0xFF`・`0b11111111` | 255（int の範囲に収まる） |
| `-0x1Fsi`・`0x7Fsb` | -31・127 |
| `[I;255ub]`・`[L;255ub]` | 要素は -1（byte として折り返してから広げる） |

符号の接尾辞（`s`・`u`）がない整数は、10 進なら符号あり、16 進と 2 進なら符号なしとして読む。

中核は符号の接尾辞を読み捨て、255 などの範囲外の値を持っていた。符号を付けた 16 進・2 進（`-0x1Fsi`）では、構文の誤りではない例外を投げていた。

## 再実行

```sh
npx vitest run packages/bridge/src/runtime-storage-ir.data.test.ts
JE2BE_SCENARIO_IDS='["datapack/snbt-unsigned"]' npx vitest run --config vitest.servers.config.ts packages/bridge/src/scenario/scenarios.servers.test.ts
```
