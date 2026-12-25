# int の範囲を超える `data get` の結果（#1537）

2026-12-26、Java 26.3 と BDS（変換済みランタイム）で実測。
根拠は `scenarios/datapack/data-get-int-range.json` と同名の `.java.json`。
`packages/bridge/src/runtime-context-ir.data.test.ts` は同じ Java 記録を中核へ直接照合する。

Java は `data get` の結果を 2147483647 と -2147483648 で止め、命令は成功する。storage・エンティティ・ブロックのどれを読んでも同じ。

| 値 | 倍率 | 結果 |
| --- | --- | --- |
| `3000000000L`・`1e10`・`1e20f`・long の最大値 | なし | 2147483647 |
| `-3000000000L`・`-1e10`・`-2147483648.5d` | なし | -2147483648 |
| `1` | `10000000000` | 2147483647 |
| `1` | `-10000000000` | -2147483648 |
| `3000000000L` | `0.5` | 1500000000（倍率を掛けた後に止める） |

- `execute store result storage … <型> <倍率>` は、止めた後の値に倍率を掛ける。long の最大値を `float 0.5` で書くと `1073741824f`、`1e10` を `long 2` で書くと `4294967294L`。
- `return run data get` の戻り値も止めた後の値になる。

中核は範囲外の数のまま返していた。そのため、スコアへの store は何も書かず、storage への store は違う値を書いていた。

## 再実行

```sh
npx vitest run packages/bridge/src/runtime-context-ir.data.test.ts
JE2BE_SCENARIO_IDS='["datapack/data-get-int-range"]' npx vitest run --config vitest.servers.config.ts packages/bridge/src/scenario/scenarios.servers.test.ts
```
