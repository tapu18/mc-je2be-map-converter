# 同じ tick の容器の読み取りを使い回す効果（#1320）

2026-12-24、開発機（Intel Core i5-11400、WSL2）、BDS 1.26.70.3。`map-01` で見つけた容器の読み直し（[#1313](1313-map-01-player-tick-stages.md)）と同じ形を自作の関数で再現し、使い回しを入れる前（main `2ddf5936` のランタイム）と後を交互に3回ずつ測った。`map-01` そのものは測り直していない（#1309）。

## 配置

`tools/measure-block-reads.ts` が作る。`#minecraft:tick` の 1 つの関数に 540 行を置く。

- 6 個の樽に、別々のアイテムを 9 スタックずつ入れる
- 270 行は `execute if block <樽> minecraft:barrel{Items:[{id,count,Slot}]} run data modify block <同じ樽> Items[{id}].Slot set value <番号>`。樽 1 個につき 45 行。2 行だけが一致し、アイテムを別のスロットへ動かして戻す
- 残りの 270 行は同じ座標で別のブロックの種類を調べ、NBT を読まずに終わる
- 樽とアイテムを置き終えてから 40 tick 待ち、続く 200 tick を集計した。時間は `Date.now()` で測り、読み取りの時間は 1 tick の合計の平均

## 結果

3 回の範囲。ms は 1 tick あたり。

| | 前 | 後 |
| --- | ---: | ---: |
| `runTick` 中央値 | 55〜57 | 16〜17 |
| `runTick` 95% | 78〜79 | 21〜22 |
| `readBlockNbt` の合計（270 回） | 33.1〜34.0 | 1.9〜2.0 |
| `readBlockCandidates` の合計（540 回） | 7.9〜8.6 | 1.4〜1.5 |
| `editBlockNbt` の合計（2 回） | 0.6 | 0.7〜1.2 |

- 呼び出しの回数は前後と全ての回で同じ
- 前の `readBlockNbt` は 1 回 0.12〜0.13 ms で、`map-01` の 0.16 ms に近い
- 計時は対象のホスト操作 1 回ごとに `Date.now()` を 2 回呼ぶ。前後とも同じ費用を含む

## 値の正しさ

`packages/runtime-host/src/block-reads.servers.test.ts` で、同じ tick の中で読んだ直後に書き、もう一度読むと新しい値になることを確かめた（3 回続けて通過）。書き込みは `data modify`、`execute store`、`item replace`、`setblock`、`clone`、NBT 付きの設置。別の座標とネザーの同じ座標は混ざらず、次の tick の前に Script API で変えた中身も読めた。

2 回目以降の読み取りが BE のスロットを読まないことは、偽ホストのテスト `packages/runtime-host/src/block-reads.test.ts` がスロットの読み取り回数で確かめる。

## 根拠

- 計測：`npm run build:runtime-host && node tools/measure-block-reads.ts 3 <前の main.js>`
- 実装：`packages/runtime-host/src/block-reads.ts`
