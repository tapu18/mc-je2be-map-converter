## 素の Java と Carpet のシナリオ比較（#458）

**`89e11a9` 時点の `scenarios/` 全51件が3回とも一致した（各回51一致・0不一致・0実行エラー）。** 素の Java 26.3 と、Fabric Loader 0.20.1・Carpet `26.3+v260915` を既定設定で入れた Java 26.3 を使った。展開された Minecraft サーバー jar の SHA-256 は両方とも `a362163eec5d1612d520772bc16e5b39c09e3b234fdc045f56bf544284ee8ae6` だった。両サーバーで各シナリオを新規ワールドから始め、プレイヤーのいない状態で同じコマンド・データパック・tick 操作を実行した。

各シナリオの `observe` に従い、`JavaServer.dump()` の保存後に読み取ったブロック・スコア・storage・エンティティなどと、効果が指定された場合は RCON で取得した効果を、既存の Java 正解データと同じ形式にそろえた。この形式の値を、許容差なしで Java 同士で比較した。[比較スクリプト](../../../packages/bridge/src/scenario/compare-carpet.ts)、[シナリオ実行と観測](../../../packages/bridge/src/scenario/run.ts)

`npm ci` と `npm run setup:servers` の後、1回ずつ番号を変えて再現できる。測定では両方の Java プロセスに同じ JVM オプションを指定した。

```sh
for run in 1 2 3; do
  JAVA_TOOL_OPTIONS='-XX:ActiveProcessorCount=3 -XX:TieredStopAtLevel=1' \
    node packages/bridge/src/scenario/compare-carpet.ts > "servers/carpet-comparison-$run.jsonl"
done
```

スクリプトは起動時に Fabric のログで固定版の Carpet が読み込まれたことを確かめる。各 JSONL 行にシナリオ ID と一致判定が出る。不一致の行には両サーバーの観測値も出る。起動や実行に失敗した場合はエラーとして記録し、終了コードは1になる。引数にシナリオ ID を渡すと、そのシナリオだけを再実行できる。

### シナリオ別の結果

| シナリオ ID | 1回目 | 2回目 | 3回目 |
| --- | --- | --- | --- |
| `blocks/setblock-fill` | 一致 | 一致 | 一致 |
| `command-blocks/conditional-chain` | 一致 | 一致 | 一致 |
| `convert/block-predicates` | 一致 | 一致 | 一致 |
| `convert/deferred-success` | 一致 | 一致 | 一致 |
| `convert/effects` | 一致 | 一致 | 一致 |
| `convert/entity-commands` | 一致 | 一致 | 一致 |
| `convert/execute-conditions` | 一致 | 一致 | 一致 |
| `convert/gimmick-vault` | 一致 | 一致 | 一致 |
| `convert/placed-entities` | 一致 | 一致 | 一致 |
| `convert/redstone-block-ops` | 一致 | 一致 | 一致 |
| `convert/runtime-command-chain` | 一致 | 一致 | 一致 |
| `convert/scores-chain` | 一致 | 一致 | 一致 |
| `convert/selectors` | 一致 | 一致 | 一致 |
| `convert/sound-particles` | 一致 | 一致 | 一致 |
| `datapack/calls` | 一致 | 一致 | 一致 |
| `datapack/command-block-tick` | 一致 | 一致 | 一致 |
| `datapack/delegated-entity-reads` | 一致 | 一致 | 一致 |
| `datapack/entity-item-nbt` | 一致 | 一致 | 一致 |
| `datapack/entity-nbt-equivalence` | 一致 | 一致 | 一致 |
| `datapack/entity-nbt-fields` | 一致 | 一致 | 一致 |
| `datapack/entity-nbt-read` | 一致 | 一致 | 一致 |
| `datapack/entity-nbt-write` | 一致 | 一致 | 一致 |
| `datapack/entity-nbt` | 一致 | 一致 | 一致 |
| `datapack/execute-anchor` | 一致 | 一致 | 一致 |
| `datapack/execute-conditions` | 一致 | 一致 | 一致 |
| `datapack/execute-context` | 一致 | 一致 | 一致 |
| `datapack/execute-dimension` | 一致 | 一致 | 一致 |
| `datapack/execute-extra` | 一致 | 一致 | 一致 |
| `datapack/execute-order-reload` | 一致 | 一致 | 一致 |
| `datapack/execute-order` | 一致 | 一致 | 一致 |
| `datapack/gimmick-door` | 一致 | 一致 | 一致 |
| `datapack/gimmick-quest` | 一致 | 一致 | 一致 |
| `datapack/load-tick` | 一致 | 一致 | 一致 |
| `datapack/macro-arguments` | 一致 | 一致 | 一致 |
| `datapack/macro-shapes` | 一致 | 一致 | 一致 |
| `datapack/schedule-day` | 一致 | 一致 | 一致 |
| `datapack/schedule-restart` | 一致 | 一致 | 一致 |
| `datapack/schedule-tick-order` | 一致 | 一致 | 一致 |
| `datapack/schedule-units` | 一致 | 一致 | 一致 |
| `datapack/schedule` | 一致 | 一致 | 一致 |
| `datapack/score-operations` | 一致 | 一致 | 一致 |
| `datapack/score-selector-conditions` | 一致 | 一致 | 一致 |
| `datapack/score-selector-holders` | 一致 | 一致 | 一致 |
| `datapack/storage-macro` | 一致 | 一致 | 一致 |
| `datapack/storage-paths` | 一致 | 一致 | 一致 |
| `entities/summon-tag` | 一致 | 一致 | 一致 |
| `scores/arithmetic` | 一致 | 一致 | 一致 |
| `scores/offline-player-name` | 一致 | 一致 | 一致 |
| `scores/runtime-boundaries` | 一致 | 一致 | 一致 |
| `scores/uuid-holder` | 一致 | 一致 | 一致 |
| `scores/zero-division-success` | 一致 | 一致 | 一致 |
