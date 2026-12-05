## BDS のランタイム storage の観測（#509）

変換済みワールドの storage は、初期化パック（`je2be_init`）のランタイムが状態として持つ。検証パックからは読めないため、BDS に入れる複製のパックの入口を `runtime-probe.ts` のプローブに差し替えた。このプローブは `scriptevent` を受けて `session.state.storage` の指定 ID を返す。ランタイムが持たない ID は返さず、必須観測は `missing` として照合に失敗する（`compare.test.ts` の「fails a required storage value that BDS did not report」）。代表マップの出力 `bedrock-world` は変更しない。

Java 26.3 で記録した進行管理区画を変換し、BDS 1.26.66.1 で動かした。第1室の `storage representative:relay_1` は次の値で、Java の NBT と全キーが一致した（`marker`、`accepted`、`candidate`）。実機テスト [progress.servers.test.ts](../../../packages/bridge/src/representative-map/progress.servers.test.ts) を3回実行し、3回とも通った。

| チェックポイント | `accepted` | `candidate` |
| --- | --- | --- |
| `relay-1-initial` | 0 | なし |
| `relay-1-before-expiry`（正解の値の入力後） | 3 | 3 |
| `relay-1-restored`（BDS 再起動後） | 3 | 3 |
| `relay-1-completed-save`（全体の再起動後） | 3 | 3 |

この実行では第1室の扉が BDS で開かず（目印の金ブロックが現れない）、第2〜4室は押下が受け付けられなかった。そのため第2〜4室の `accepted` は Java の3に対し0、`candidate` は欠落として差分になった。storage の観測は同じ時点のスコア（`readback` など）と矛盾しない。区画全体の不一致は [#420](https://github.com/tapu18/mc-je2be-map-converter/issues/420) で扱う。
