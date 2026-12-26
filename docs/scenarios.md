# 正解データのシナリオ

Java版サーバーで実行した結果を正解として記録し、BE で実行した結果と比べる仕組み（#38、design.md 6章）。機能を実装するときは、先にシナリオを書いて Java の結果を記録し、BE 側がそれに一致するように作る。

## ファイル

| パス | 内容 |
| --- | --- |
| `scenarios/<分類>/<名前>.json` | シナリオ（手で書く） |
| `scenarios/<分類>/<名前>.java.json` | Java で記録した正解データ（自動で書かれる。コミットする） |
| `packages/bridge/src/scenario/` | 実行・正規化・比較の実装 |

## シナリオの形式

```json
{
  "description": "何を確かめるか",
  "setup": ["scoreboard objectives add t dummy"],
  "actions": [
    { "run": "scoreboard players set #a t 7" },
    { "commandBlocks": [{ "pos": [2, -50, 2], "kind": "impulse", "facing": "south", "command": "say hi" }] },
    { "ticks": 5 }
  ],
  "observe": { "scores": ["t"], "blocks": [{ "from": [10, -50, 10], "to": [12, -50, 12] }], "entityTags": ["probe"] },
  "bedrock": { "actions": [] },
  "knownDiffs": { "scores.t.#a": "差分の理由" }
}
```

- `setup` と `actions` は、読み込み範囲（x・z が 0〜63）の中で行う。地面は y=-61（両エディションとも平坦ワールド）。
- `run`：コマンドを1つ実行する。Java では誤り（`Unknown or incomplete command` など）があればシナリオの失敗になる。
- `commandBlocks`：コマンドブロックを置く。`kind` は `impulse` / `chain` / `repeat`、`facing` は Java の向きの名前。`alwaysActive` の既定は true。
- `ticks`：tick を進める。Java は `/tick freeze` の状態から `/tick step` で決定的に進む。BE は実時間で待つ（止められない）。
- `input: {player, command}`：`players` の試験プレイヤーが入力するコマンド（#724）。`play` 専用。Java は `execute store success storage je2be_scenario:input ok byte 1 as <player> at @s run <command>` で実行して成否を取り、BE は変換後の入口（`trigger` は `/je2be:trigger`）をプレイヤー本人の `Entity.runCommand` で実行し、`successCount` が 1 以上なら成功とする。GameTest の `chat` ではコマンドが実行されないため。`observe.inputs: true` で各入力の成否を実行順に `inputs.<番号>` として比べる。プレイヤーの権限レベルとチャット UI は確かめない（#421）。例は `convert/trigger-input`
- `interact: {player, tag}`：`players` の試験プレイヤーが、タグで1体に決まるエンティティを今の手持ちで右クリックする（#1182）。`play` 専用。Java は Carpet の偽プレイヤーがエンティティの位置から 0.5 上を見て `use once`、BE は GameTest の `interactWithEntity` で行う。届く位置へは先に `run` の `tp` で動かす。結果はスコアやプレイヤーの所持品で観測する。例は `tier3/copper-golem-held-item`
- `useOn: {player, block, face}`：`players` の試験プレイヤーが、ブロックの位置にある薄いもの（額縁など）を今の手持ちで右クリックする（#1222）。`play` 専用。`face` は表の向き（床に置いた額縁なら `up`）。Java は支えの面のすぐ手前を見て `use once`、BE は GameTest の `useItemInSlotOnBlock` で行う。BE は続けて使うと受け付けないので、間を 10 tick 以上空ける。例は `convert/item-frame-puzzle`
- `restart: true`：Java を保存・停止して同じワールドを再起動し、再び tick を停止する。起動から停止までには tick が進み得るため、境界時刻の期待値には使わない。`bedrockPending` か `bedrockRuntime: "actions"` の `actions` 専用（BE の扱いは下の `bedrockRuntime: "actions"` を参照）。
- `observe`：比べる対象。スコアは目的変数ごと、ブロックは範囲、エンティティは指定のタグのどれかを持つものを「種類 タグ一覧」ごとに数える。
- `bedrock`：BE で実行する内容を変える場合（変換器ができるまでの手書きの対応）。省略すると同じものを実行する。
- `play`：変換を通すシナリオ（#61）。書くと、Java で `setup` と `actions` まで行ったワールドを保存して変換器（`convertWorld`：コマンドブロックのコマンドの書き換え＋Chunker＋エンティティとスコアの初期化パック）に通し、BE はその変換後のワールドから `play` を行う。Java は同じセッションのまま `play` を続ける。BE の操作を変えたいときは `bedrock` ではなく変換器を直す（`bedrock` とは併用できない）。例は `scenarios/convert/`
- `play` で動かすインパルスのコマンドブロックは、互いに1マス以上空けて置く（#1472）。ボタンで操作する検証用マップ（`packages/bridge/src/playtest.ts`）では、押された状態のボタンを `setblock` で置く。付いたブロックの隣のインパルスは、Java では動かず、BE では同じ tick に動く（[#1437 の実測](findings/05-コマンドの意味の違い/1437-set-button-power.md)）。BE ではその順も決まらない（[#722 の実測](findings/05-コマンドの意味の違い/722-impulse-order.md)）。隣り合う配置は `toPlaytest` が失敗にし、`npm run check` でわかる
- `play` で別々の入力から動かすインパルスも、後のものが前のものの結果を読むなら、間に `{ "ticks": 10 }` を入れる（#1582）。続けて `setblock` すると、BE では同じ tick に起動することがあり、その中の順は入力の順と限らない（[実測](findings/05-コマンドの意味の違い/1582-separate-input-order.md)）。例は `convert/player-clear`
- `play` は `datapack` と併用できる（#375）。データパックは変換後の BE のランタイムで動く。BE ではワールドを開いた時点から tick 関数が動き、実時間で待つので、tick 関数とコマンドブロックの状態が1回で落ち着くように書く。BE の観測はスコアとブロックだけで、`observe.storage` は使えない。例は `convert/gimmick-vault`
- `chainRoute`（`native` か `runtime`）を `play` と一緒に書くと、変換器が全コマンドブロックのチェーンをその方式に振り分けたことを変換レポートで確かめ、違えば BE を起動せずに失敗する（#377）。静的な書き換え（BE コマンドのまま）の照合であることを固定するときに使う。例は `convert/execute-conditions`
- `bedrockRewrite`：Tier3 の BE 側の実装で照合する（#1152）。`play` 専用。Java は元の仕掛けのまま動かし、変換に渡すワールドだけを書き直す。`script`（シナリオのディレクトリからの相対パス）と `functions`（置き換えるか追加する関数）を書く。一緒に直す関数の Java の行は `javaFunctions`、コマンドブロック（オーバーワールド）は `commands: [{pos, command}]` に書く。正解は元の仕掛けの記録なので、足しても記録し直さない。例は `tier3/bedrock-rewrite`。
- `java: {version, enabledPacks}`：作品の版と有効パックのサーバーで記録する（#1448）。`version` は `tools/java-grammars.json` か固定版の版、`enabledPacks` は `vanilla` のほかに有効にする組み込みのパック（1.20.4 の `bundle`・`update_1_21` など、省略可）。`play` で変換に渡すワールドも同じサーバーで作る。サーバーは実行時に取得する。値は `node packages/converter/src/cli.ts extract <ワールド> --summary` の `java` で得られる。
  - 正解は `<名前>.java.json` に、記録した版と一緒に残る。シナリオの版と違う記録は BE の照合で失敗する。`JE2BE_JAVA_VERSION` の版別の記録では飛ばす
  - まだ変換の対象にしていない版（`testOnlyVersions` の 1.20〜1.20.2）でも、シナリオの中だけは変換して BE と照合する（#1667）。`tick` コマンドのない 1.20.2 以前では、`ticks` は実時間で進む
  - 1.20.2 の Carpet では、偽プレイヤーをセレクタの `name=` で選べない
  - 改名されたブロック（1.20.3 の `grass` → `short_grass`、1.21.9 の `chain` → `iron_chain`）は、記録には元の名前を残し、BE と比べるときに今の名前へ直す。エンティティの種類の改名は直さない
  - `bedrockRuntime` とは併用できない。`players` は、Carpet を固定した版（1.20.2・1.20.4・1.20.5。`packages/bridge/src/scenario/legacy-carpet.json`）だけで使える（#1630）。旧版の Carpet は初回の実行時に取得する。例は `convert/macro-lines-players-1-20-4`。ボタンで操作する検証用マップにも入れない
  - 例は `tier3/legacy-item-key`（旧形式のアイテムと有効パックのブロック）と `convert/renamed-block-1-20-4`
- `knownDiffs`：調査済みの差分と理由。ここにない差分はテストの失敗になる。差分がなくなったら消す（残っていると失敗になる）。理由には受け持ちの Issue 番号を添える。storage の入れ子の compound は、その下のキー（`storage.probe:result.values.align_xyz`）を書くとキーごとに分けて比べ、書いていないキーの差分は失敗のまま残る（#584）。

### データパックと BE 未実行

```json
{
  "description": "load で初期化した storage を関数で更新する",
  "setup": [],
  "datapack": {
    "functions": {
      "example:init": ["data modify storage example:state trace set value []"],
      "example:probe/append": ["data modify storage example:state trace append value 7"]
    },
    "functionTags": {
      "minecraft:load": { "values": ["example:init"] },
      "example:probe": { "values": ["example:probe/append"] }
    }
  },
  "actions": [{ "ticks": 1 }, { "run": "function #example:probe" }],
  "observe": { "storage": ["example:state"] },
  "bedrockPending": "M2 のデータパック実行が未実装（#102）"
}
```

- 座標は x・z とも 0〜63 の範囲に置く。Java は `forceload`、BDS は ticking area でこの範囲だけを読み込む。範囲外への移動は、BDS の `Entity.tryTeleport` がチャンクの読み込み状態によって失敗し、実行ごとに結果が揺れる（#521、`docs/findings/04-Script-API/521-teleport-outside-loaded-area.md`）。
  - 範囲外の座標そのものを確かめるシナリオは例外とし、理由を `description` に書く。エンティティを置く場合は `setup` の `forceload` でそのチャンクを読み込む。2026-12-13 の洗い出し（#728）で残した範囲外の座標と、その後に足したものは次のとおりで、エンティティを置くのは `execute-extra` だけ。
    - `datapack/execute-extra`：`align` の負座標の切り下げを見るため marker を x=-2 に置く。チャンク [-1, 0] は `setup` の `forceload` で読み込み、変換後も復元される（#652）。`if loaded` は未読み込みの座標を読む。
    - `convert/forceload`：`forceload add` したチャンクへの `setblock` を確かめる（ブロックだけ）。
    - `datapack/remembered-facing-sections`：BE が新しく生成するチャンク（x=1024〜1087、z=1024〜1055）の、何もない区画への書き込みを確かめる。`actions` の `forceload` で読み込む（#1501、ブロックだけ）。
    - `convert/deferred-block-reads`・`datapack/execute-conditions`：未読み込みの位置に対する条件の結果を確かめる（読み取りだけ）。
- `datapack.predicates` は名前空間付き ID から predicate JSON への対応。指定した Java 版の predicate(s) ディレクトリへ配置する。例は `datapack/predicates`。
- `datapack.lootTables` は名前空間付き ID からルートテーブル JSON への対応。指定した Java 版の loot_table(s) ディレクトリへ配置する。例は `datapack/loot`。
- `datapack.recipes` は名前空間付き ID からレシピ JSON への対応。指定した Java 版の recipe(s) ディレクトリへ配置する。JSON の書式は版に合わせて書く（1.20.4 の結果は `item`、1.20.5 以降は `id`）。例は `convert/macro-lines-players`。
- `datapack.structures` は構造物 ID からルート compound の SNBT への対応。Java に渡す際に gzip 圧縮した NBT として `structure`（旧版は `structures`）に書く。例は `convert/place-template`。
- `datapack.functions` は、名前空間付きの関数 ID から .mcfunction の行の配列への対応。先頭の `/` を省き、マクロ行は `$` で始める。
- `datapack.functionTags` は、名前空間付きのタグ ID から Java のタグ JSON への対応。入れ子のタグは `"#example:other"` で参照する。`minecraft:load` と `minecraft:tick` も同じ形式で書く。
- `datapack.entityTypeTags` は同じ書式のエンティティ種別タグ。シナリオの Java 版に合う `tags/entity_type` または `tags/entity_types` に配置する。
- Java は有効な空パックで起動する。tick を止めて `setup` を実行し、関数とタグを書き込んで `reload` を行う。関数が読み込まれてから `actions` へ進む。load・tick 関数を動かすには `ticks` で明示的に進める。
- `observe.storage` では ID ごとに Java の保存 NBT を JSON に変換した値を記録する。リストの並びは保存する。long は文字列になり、そのほかの数値型の区別は省く。
- `bedrockPending` は BE を実行できない理由。Java の記録と照合は通常どおり行い、BE のテストは理由付きでスキップする。`bedrock`、`play`、`knownDiffs` とは併用できない。理由には受け持ちの Issue 番号（`#数字`）を書く。ないとシナリオの読み込みが失敗する（#584。受け持ちのない理由が、閉じた Issue を指したまま照合の漏れを隠していた）。番号の Issue が開いているかは PM 巡回で確かめる。
- `bedrockRuntime: "actions"` はデータパックの関数を変換済みランタイムで動かして比べる。Java は `setup` とパックの読み込みまでを保存して変換する。`actions` の各 `run` は BE 側だけ、シナリオ専用の名前空間 `je2be_scenario:action/<番号>` の1行の関数にして変換器に通す（BE には Java のコマンドを RCON のように直接ランタイムへ渡す口がないため）。BE ではランタイムの毎 tick の処理の合間（`schedule` の tick 番号が Java の `tick step` と同じになった時点）でその関数を順に呼び、`ticks` はランタイムの tick 番号で待つ。最後にスコアを投影してからスコアとランタイムの storage を観測する。中核が未対応として失敗した操作は止めずに続け、テストの出力に一覧を出す。その影響は差分として現れるので、理由を `knownDiffs` に書く。`run`・`ticks`・`restart` を使える。BE は読み込み範囲（overworld の X/Z=0..63）のブロックが読めるまで操作を始めない（読み込み前の `summon` は失敗する。#557）。待つ間もランタイムの tick は進むので、最初の起動では `minecraft:load`・`minecraft:tick` のないデータパックのときだけ待つ（あるときは従来どおり最初の合間から始め、tick 番号を起動から数える）。
- `bedrockRuntime: "actions"` の時間の上限は、`run` 1 つにつき 5,000 ms（製品の 1 tick は 4,000 ms）。結果を Java と比べるためのもので、製品の tick に収まることは確かめない（[実測](findings/08-性能/1364-branch-limit-10000.md)）
- `bedrockRuntime: "actions"` の `restart`（#557）：BE はその合間で保留スコアを投影し、ランタイムの状態を確定して保存し、次の手順の番号をワールドの動的プロパティに書いてから、ランタイムの tick を止める（Java が tick を止めたまま保存するのに合わせる）。ブリッジは BDS を `stop` で正常に保存・停止して同じワールドで起動し直し、ランタイムは確定済みの状態から復元して `minecraft:load` を動かす。続きの手順は、復元後の最初の合間（読み込み範囲が読めてから）に再開し、`ticks` は復元したランタイムの tick 番号で数える。再起動の間も世界の tick は進むので、BE の世界時刻（`time query` など）に依存する値は揺れる。期待値にせず、理由を `knownDiffs` に書く。`players`・`loadedDimensions` とは併用できない。強制終了は扱わない（#392・#393）
- `observe.storage` の差分は、根が複合値なら最上位のキーごとに出す（`storage.m2:calls.executors`）。既知の差分が同じ storage の別のキーの差分を隠さないようにするため。
- `loadedDimensions: ["nether"]` は `bedrockRuntime: "actions"` の追加観測範囲。BE は指定ディメンション（`nether` / `the_end`）の X/Z=0..63 を tickingarea で読み込んでから実行する。Java の追加範囲は setup の `forceload` で明示する。試験プレイヤーの移動だけでは BDS の別ディメンションを読み込めないために使い、製品の読み込み保証とはしない。
- `javaWaitForChunks` には Java の `setup` 直後に読み込みを確認する対象を書く。各要素に `dimension` とブロック座標 `pos` を指定する。たとえば `datapack/selector-volume` は `setup` でネザーを `forceload` し、マーカーの座標を含むチャンクで `execute if loaded` の成功を待つ（#861）。
- `bedrockRuntime: "load-tick"` は起動順序の検証に使う。Java の準備と最後の tick 操作の直前までを保存して変換し、BE の指定 tick でスコア投影と確定済み storage を観測する。実行モードのない `datapack` と `observe.storage` には `bedrockPending` が必要。
- `bedrockRuntime: "tick-end"` はコマンドブロックと tick 関数の依存の検証に使う（#369）。準備は `load-tick` と同じ。BE は、変換したコマンドブロックがランタイムを起動した（キューに移したチェーンの起動を含む）tick を 1 から数え、指定 tick 数目の起動の直後のランタイムの tick で、保留スコアを投影し、キューに移したチェーン（#236・#370）を実行した後、`schedule`・tick 関数の前に、BE のスコアとランタイムの storage を観測する。これが Java の第 N tick の終わりに当たる。BE はコマンドブロックのチャンクの読み込みが遅れるため、tick 関数はコマンドブロックが一度動くまで何もしないように書く。起動した tick が途中で途切れると失敗する。

## 比較の決まり

- ブロックは Java 形式（`minecraft:oak_stairs[facing=east,half=top]`）にそろえて比べる。`bedrockRuntime` を使わない照合では、BE のブロックを Geyser の対応表で Java の状態に戻す（#1448）。対応がないものと、BE の状態から一意に戻せないものは「比べられなかった値」として表示する。調査用では失敗にしないが、requiredObservationsで必須にした対象なら失敗にする。
- エンティティのタグは順序を無視する（Java は集合として保存する）。
- `entityDetails: true` を指定すると、`entityTags` に一致した各エンティティの名前とブロック座標も比べる。位置は各座標を切り下げ、セル内の移動を許容する。種類・タグの組ごとに配列で比べるため、同じタグを持つエンティティが増減すると差分になる。
- `entityScores` に目的変数名を列挙すると、Java はエンティティの UUID、BE はエンティティのスコアボード ID から値を取得し、`entityDetails` 内で比較する。配置だけを確かめる `play: []` の例は `convert/placed-entities`。防具立ての小数座標と向きは `placed-entities.servers.test.ts` で別に確認する。

- `entityEffects` は一意に付けたエンティティタグから、観測する Java の効果 ID の配列への対応。Java は `data get entity`、BE は `getEffect` を使う。効果なしは `null` として比較し、対象が見つからなければ失敗する。増幅度と無期限（`-1`）は完全一致を求め、有限の残り時間は BE の観測時刻のずれとして10 tick まで許容する。
- `entityPoses` は一意に付けたエンティティタグの配列。各エンティティの小数の座標と向き（`[ピッチ, ヨー]`、ヨーは -180 以上 180 未満にそろえる）を小数第3位に丸めて比べる。座標と向きは 0.01 まで許容し、ヨーは 360 度の回り込みを考慮する。見つからなければ `null`（存否を比べる）、同じタグが複数あれば失敗する。例は `convert/entity-commands`

## 実行と記録

```sh
npx vitest run --config vitest.servers.config.ts packages/bridge/src/scenario   # 全シナリオを実行
npm run scenarios:record                                                         # 全シナリオの正解データを記録し直す（Java だけ）
JE2BE_SCENARIO_IDS='["scores/arithmetic"]' npm run scenarios:record              # 名前で選んだシナリオだけを記録し直す（Java だけ）
```

- `JE2BE_SCENARIO_IDS` は、`scenarios/` からの相対パス（拡張子なし）の JSON 配列。複数を並べられ、存在しない名前があれば失敗する。
- `scenarios:record` は Java のテストだけを選ぶ `-t java` を持つので、`-- -t …` を足さない（`-t` が2つになり、Vitest が引数の解析で落ちる。#1415）。正規表現で選ぶときは、下の「旧版 Java の記録と照合」のように Vitest を直接呼ぶ。
- `JE2BE_SCENARIOS_DIR=<ディレクトリ>` を付けると、`scenarios/` の代わりにそのディレクトリのシナリオを読み、正解データもそこに書く。利用者の作品の断片をリポジトリに置かずに照合するために使う（[Tier3 の skill](../.claude/skills/tier3-rewrite/SKILL.md)）。
- 正解データがないシナリオは、手元では実行時に記録される。CI では失敗になるので、記録してからコミットする。
- Java版サーバーのバージョンを上げたら記録し直し、差分を確かめてからコミットする。
- 1シナリオごとに新しいワールドで起動する（1本あたり十数秒）。`bedrockPending` の場合は Java だけを起動する。
- データパックの Java 照合に絞る場合は、上の Vitest コマンドに `-t 'scenario datapack/.*java'` を付ける。

## ギミックとしての評価

パース成功率・静的な出力可否と、ギミックの成立率は別の指標とする。
`docs/evaluation.md` に従い `evaluations/` へ開始条件・操作・成功条件・必須機能・進行上の必須／任意を記録する。
成立の根拠には対応するシナリオ・実行したコミットを残し、手修正・既知差分・比較不能を隠さない。
必須ギミックが未検証ならクリア確認済みとしない。サーバー内検証だけでは実クライアントの通しプレイを確認したことにならない。
集計は `npm run evaluate:gimmicks -- evaluations/scores-chain.observed.json`。

## 製品の出力を確かめるとき

`play` で変換を通すシナリオには `requiredObservations`（正規化後の `scores.t`・`blocks` 等）を必ず書く。
必須項目の不足・比較不能は成功にしない。knownDiffsを許容した成功と完全一致は区別して結果を表示する。
変換後は `worldSettings: "preserve"` で設定を補わず起動する。観測用のtickingareaは使うため、
利用者の読み込み範囲や実クライアントの取り込みまで確認した意味ではない。詳細は `docs/output-validation.md`。

### 旧版 Java の記録と照合

`npm run setup:grammars -- 1.20.6 1.21.4 1.21.11 26.2` で固定サーバーを用意する。
次のように版を指定すると、`<名前>.java.1.20.6.json` に記録する。

```sh
JE2BE_JAVA_VERSION=1.20.6 JE2BE_RECORD=1 npx vitest run --config vitest.servers.config.ts packages/bridge/src/scenario -t 'scenario (datapack|scores)/.*java'
```

1つのシナリオだけなら `JE2BE_JAVA_VERSION=1.20.6 JE2BE_SCENARIO_IDS='["scores/arithmetic"]' npm run scenarios:record` を使う。Vitest を直接呼ぶとき、`JE2BE_RECORD` を省くとその版の記録と照合する。既定版の記録と BE の比較は従来の `.java.json` を使う。版別実行では Java のテストだけを選ぶ。作品の版で記録して BE とも照合するときは、シナリオの `java` を使う。

`execute-zero-observations.java*.json` は通常のシナリオ形式ではなく、#220 の保存 NBT とコマンド応答の実測記録である。`JE2BE_JAVA_VERSION=1.20.6 JE2BE_RECORD=1 npx vitest run --config vitest.servers.config.ts packages/bridge/src/execute-zero.servers.test.ts` で版別に記録し、`JE2BE_RECORD` を外して照合する。既定版は `JE2BE_JAVA_VERSION` も省く。旧版には上記 `setup:grammars` が必要。

### 試験プレイヤーとワールドのスポーン（#358）

`players: ["Probe"]` を指定すると Java は固定版 Carpet の偽プレイヤー、BE は GameTest の試験プレイヤーを生成する。位置は 8.5 -59 8.5。Java の setup 前、BE の setup/play 前に生成し、GameTest が自動設定する個人リスポーン地点は API で解除する。旧版は、Carpet を固定した 1.20.2・1.20.4・1.20.5 だけで使える（#1630、#1667）。Vanilla/Carpet の同値性比較には使わない。

`bedrockRuntime: "actions"` でも `players` を使える。BE は試験プレイヤーの生成・初期位置への移動完了後に操作を開始する。

`observe.players` に名前を指定すると、アイテム ID ごとの合計所持数、レベル、そのレベル内の経験値ポイント、保存された個人リスポーン座標を比較する。`observe.worldSpawn: true` はワールドのスポーン座標を比較する。向き・ディメンション・死亡後の実際の復活位置はこの観測の対象外。

変換シナリオのプレイヤー状態は `play` 内で初期化する。Java のプレイヤーデータを BE の試験プレイヤーに引き継ぐ機能ではない。例は `convert/player-clear`、`player-experience`、`player-spawnpoint`。
