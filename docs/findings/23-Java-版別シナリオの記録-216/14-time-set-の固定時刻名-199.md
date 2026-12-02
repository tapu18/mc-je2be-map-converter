### time set の固定時刻名（#199）

`packages/bridge/src/time-marker-normalize.servers.test.ts` は Java 1.21.11 と 26.1 で tick を止め、`time set day/noon/night/midnight` 後の保存値を調べた。旧版の `level.dat` の `DayTime` と新版の `world_clocks.dat` の overworld `total_ticks` を 24000 で割った余りは、両版とも順に 1000・6000・13000・18000 だった（3回実行、既定データパック）。
