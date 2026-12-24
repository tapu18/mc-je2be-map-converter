# 擬似プレイヤーの使用は、前の使用から 10 tick 経つまで拒否される（#1287）

BDS 1.26.70.3、GameTest 1.0.0-beta で 2026-12-24 に測った。根拠は [計測](../../../poc/advancement-triggers/use-cooldown.servers.test.ts) と [結果](../../../poc/advancement-triggers/results-use-cooldown.json)。1 回目の `useItemInSlot` が true を返した時点を 0 とし、次に true が返るまで毎 tick 試した。

| 変えた条件 | 結果 |
| --- | --- |
| 使用を続ける長さ（0・3・6 tick）、リンゴと棒 | 9 tick 目まで false、10 tick 目に true。`stopUsingItem` の時点には左右されない |
| 使用を 12 tick 続けてから止める | 止めた tick で true |
| 6 tick 使って止め、1〜6 tick 空ける | 10 tick 目より前は false、以後は true。途中で拒否されても延びない |
| 1 回目の使用を tick の中で 15〜40 ms 遅らせる | 10 tick 目が 500 ms より短くても true |
| 止めた tick で 300 ms 止める | 500 ms を過ぎていても 9 tick 目までは false、10 tick 目に true |
| 毎 tick 30・60・120 ms の負荷をかける | 9 tick 目まで false、10 tick 目に true |

- 拒否は実時間ではなく tick 数で決まる。
- 続けて使うテストは、固定の tick 数を待たず、`useItemInSlot` が true を返すまで毎 tick 試す。`advancement-triggers.servers.test.ts` は 6 tick 使って 4 tick 待っていたため、2 回目がちょうど境目の 10 tick 目に当たっていた。
- CI では、この 10 tick 目の使用が 2 回続けて拒否された（[run 51083043376](https://github.com/tapu18/silkport/actions/runs/51083043376/job/157739401948)）。
