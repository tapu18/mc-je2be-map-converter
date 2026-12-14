# Java → Bedrock 互換性台帳（#105）

[台帳（JSONL）](compatibility.jsonl) · [族別・方式別の集計と未調査の頻度上位](compatibility-summary.md) · [生成元の版・コーパス集計（JSON）](compatibility-sources.json)

召喚・保存エンティティの状態キー別の判定は [初期状態の対応台帳](entity-initial-state.md) を参照。

## 対象と行の意味

| 族 | Java 側の正本と項目 |
| --- | --- |
| `command` | `commands.json` にある `executable: true` の節と `execute` に redirect する修飾句。根から節までのリテラルと引数名・パーサー型をキーにする |
| `particle` / `sound` / `entity` | `registries.json` の `particle_type` / `sound_event` / `entity_type` |
| `component` / `advancement_trigger` | `data_component_type` / `trigger_type` |
| `loot_function` / `loot_condition` / `loot_entry` | `loot_function_type` / `loot_condition_type` / `loot_pool_entry_type`。条件は predicate とルートテーブルで共有 |
| `effect` / `attribute` / `game_rule` | `mob_effect` / `attribute` / `game_rule` |
| `click` / `hover` | Java サーバー配布 JAR の `ClickEvent.Action` / `HoverEvent.Action` のシリアライズ名。クライアント専用の列挙値も含む |

`datapack.json` から、advancement、predicate、loot table がデータパックに要素を持つことを確認する。
個別のブロック・アイテム・リソースパック形式などを追加するときは、族ごとに正本と集計範囲を決める。
対応する調査は #111（ブロック）と #119（リソースパック）で追跡する。

1行に1項目を置く。安定キーは `(family, id)`。生成順はキー順で、Java 側の出典を `javaSource` に持つ。

- `method` は `native`（ネイティブ）、`rewrite`（書き換え）、`runtime`（ランタイム）、`asset`（素材作成）、`approximation`（近似）、`impossible`（不可能）、`uninvestigated`（未調査）。
- `implementation` は `unknown`（不明）、`planned`（設計上の候補）、`partial`（確認範囲内で出力あり）、`output`（出力対応）、`loss-only`（イベント等を捨てる処理と警告のみ）。初版では機能全体の `output` 判定は付けていない。
- `loss` は確認した欠落や条件付きの制約。詳細が未確認の場合は `null`。`issue` は根拠になった実装または今後の検証を追跡する Issue 番号。未割り当ては `null`。族全体の追跡先と段階の未承認案は [#106 の提案](proposals/compatibility-milestones.md) を参照する。
- `evidence` に確度 `measured`（実測）、`estimated`（推定）、`unconfirmed`（未確認）、出典と確認範囲を持つ。実測は記録された Java・BDS・必要な対応表の版に限定する。
- `frequency` は `lines`（コマンド行）、`definitions`（JSON定義ファイル）、`maps`（その項目を使う上位ZIPの本数）。未計数の欄は `null`、計数対象内で未検出なら `0`。コーパスを渡さなければ `frequency` 全体が `null`。

`loot_condition` と `advancement_trigger` の行は、中核が評価する一覧（`runtimeConditions`・`runtimeTriggers`）から `runtime` を付ける（#582、[`tools/compatibility-conditions.ts`](../tools/compatibility-conditions.ts)）。根拠は、その条件を使うシナリオ・テストを読んで決め、見つからなければ生成が失敗する。行の中で評価できない項目は `loss` に書く。`method: uninvestigated` の行は、ランタイムが評価しない。条件の行の根拠は predicate ファイルと進捗の評価。ルートテーブルの中の条件も同じ評価器を使う。`loot_entry` と `loot_function` の行も、中核の一覧（`runtimeLootEntries`・`runtimeLootFunctions`）から同じ方法で付ける（#894）。

コマンド形の初期判定は未調査。生成器は引数の代表値で試験入力を作り、同じ実行可能節にパースされ、既存書き換え器が出力したときに方式を付ける。警告があれば近似、出力の文字列が変われば書き換え、他はネイティブ候補。
確度は未確認。値の組み合わせ、連鎖、実行成功の検証は #112 で追跡する。
対応表付きの音・粒子は近似扱い。BDS で成功件数 1 が返ったという実測には架空 ID も含まれるため、各 ID の再生・描画は引き続き未確認。
エンティティの ID はセレクター書き換えに限る。配置・振る舞いは別途確認が要る。
音・粒子・エンティティ・効果の実測根拠は、生成器に固定のサーバー版を書かず、`tools/servers.json` の Java・BDS 版を `evidence.scope` に記録する（#585）。これは CI と版上げ手順で `packages/bridge/src/sound-particles.servers.test.ts` と `packages/bridge/src/rewrite.servers.test.ts` が対象版に対して通ることを前提とする。生成器は両テストファイルが存在し対応する検証を含むこと、および `servers/mappings/mappings.json` の revision が `packages/converter/src/geyser-source.ts` の `GEYSER_SOURCE.revision` と一致することを確かめ、満たさない場合は失敗する。
`runtime` は、Java で記録したシナリオをランタイムがフェイクホスト上で実行し、Java の結果と照合した形に限る（#343）。対象のシナリオと試験は `tools/compatibility-runtime.ts` に列挙する。試験ファイルが存在しないか、シナリオ名を含まなければ生成は失敗する。
シナリオの各行の `execute` 修飾句と、ランタイム自身が評価する末尾（`function`、`return`、スコア・storage・schedule、ブロック API で書く単純な `setblock`、`run` のない条件）に付ける。フェイクホストのネイティブ実行に任せた末尾（`summon` など）には付けない。マクロの `$` 行は固定の形として数えない。
確度は実測だが範囲は「フェイクホストでの照合」で、BDS での実行（#200・#102）、他の値と文脈は未確認。
Geyser 対応表の出典と許諾表示は [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) にある。

## 族ごとの追跡先（#106）

各台帳行の `family` をキーに次の Issue へたどる。行の `issue` は従来どおり個別判定の根拠を保持し、族の追跡先とは別に扱う。族 Issue は完了範囲を子 Issue に分割する。

| family | 追跡 Issue |
| --- | --- |
| `advancement_trigger` | [#176](https://github.com/tapu18/mc-je2be-map-converter/issues/176) |
| `attribute` | [#177](https://github.com/tapu18/mc-je2be-map-converter/issues/177) |
| `click` | [#178](https://github.com/tapu18/mc-je2be-map-converter/issues/178) |
| `command` | [#179](https://github.com/tapu18/mc-je2be-map-converter/issues/179) |
| `component` | [#180](https://github.com/tapu18/mc-je2be-map-converter/issues/180) |
| `effect` | [#181](https://github.com/tapu18/mc-je2be-map-converter/issues/181) |
| `entity` | [#182](https://github.com/tapu18/mc-je2be-map-converter/issues/182) |
| `game_rule` | [#183](https://github.com/tapu18/mc-je2be-map-converter/issues/183) |
| `hover` | [#184](https://github.com/tapu18/mc-je2be-map-converter/issues/184) |
| `loot_condition` | [#185](https://github.com/tapu18/mc-je2be-map-converter/issues/185) |
| `loot_entry` | [#186](https://github.com/tapu18/mc-je2be-map-converter/issues/186) |
| `loot_function` | [#187](https://github.com/tapu18/mc-je2be-map-converter/issues/187) |
| `particle` | [#188](https://github.com/tapu18/mc-je2be-map-converter/issues/188) |
| `sound` | [#189](https://github.com/tapu18/mc-je2be-map-converter/issues/189) |

## 頻度と進捗

#47 と同じ `selectCommandGrammar`・書き換え器、および #15 の読み取り専用スキャンを用いる。
コマンド行は、選択した版の文法から公式キーを作り、現在の台帳に同じキーがある場合に加算する。
`tp` のような redirect は行き先の実行可能節に対応づける。`execute ... run ...` は最後に実行するコマンドの節に加算する。
`run` のない実行可能な条件は末尾の `execute` 節に加算する。中間の修飾句もそれぞれ加算する。同じ修飾句が1行に繰り返されても1回と数える。修飾句の初期判定は未調査で、上書きファイルで判定できる。

- 音・粒子・効果・属性・ゲームルールは該当するコマンド引数、エンティティは `summon` とセレクターの明示 ID を数える。旧ゲームルール名は変換器と同じ対応表で 26.3 の ID に集約する。Java の `doFireTick` と `allowFireTicksAwayFromPlayer` は、1.21.11 で両方を置き換えた `fire_spread_radius_around_player` に集約する。
- データコンポーネントはアイテム引数とアイテム述語のコンポーネント参照、クリック・ホバーはパース済みのテキスト／スタイル内のアクションを数える。埋め込み NBT、本や看板の保存データ、リソース内のテキストは範囲外。
- 進捗の `trigger`、predicate とルートテーブルの `condition`、ルートテーブルの `function` とエントリーの `type` を定義JSON内で走査する。インライン定義やコマンドから定義への参照解決は範囲外。不正な JSON は入力ファイル数に含む。
- 同じ項目は1行または1定義ファイルにつき1回。族の行・定義ファイル数は各項目の件数を足すため、同じ行・定義が別項目にも入る。族の作品数は重複を除く。公開出力には公式語彙と計数結果を使う。本文・パック名・ファイル名・独自ID・作品ごとの集計は 一時 JSONL に留める。

集計の「対応表・代表入力で出力ありと判定した項目の頻度比」は、族ごとに `partial` または `output` の項目で観測した行数／定義ファイル数を、台帳に対応づいた同じ単位の総数で割る。未調査、素材の候補、`loss-only` は分子から除く。
ID 等の族の「書き換え器の出力行の割合」は、台帳に対応づいた ID 参照の行数を分母とし、その行を既存書き換え器が出力した数を分子とする。版選択やパースに失敗した行、および現在の台帳にない ID は含まない。同じ行が異なる ID を参照すればそれぞれ数える。定義のみの族は対象外。項目判定の比率は対応表や代表入力に基づき、行自体の出力を意味しない。コマンド全体についても、形が対応づいた実際の行の出力数を別に載せる。
どちらも静的な指標。観測外の用途、ゲーム内の実行成功、進行への重要性は別途検証する。

## ゲームルールの判定（#318）

旧名、新 ID、Java の値の型は Java 1.21.10 と 26.3 の固定 `commands.json` で照合する。BE の対応名、値の型、照会可否は BDS 1.26.66.1 の `gamerule` 一覧と、設定後の読み返しで確認する。ルールの効果そのものは調査範囲外。

- `native` は代表名のまま設定できる `pvp`。Java の名前空間付き表記では名前空間を取り除く。
- `rewrite` は対応する BE ルールへ書き換える。値域や照会の制限は `loss` に記録する。
- `impossible` は、BDS に相当するルールが見つからないか、公式仕様上、似たルールが別の動作を制御する場合。変換レポートには理由と Java 側で見直す箇所を記録する。

1.21.11 で `doFireTick` に代わった延焼距離は、`0` をオフ、既定値の `128` をオンとして BE の `doFireTick` に変換する（#865）。ほかの距離と照会は BE の真偽値に対応づけられないため、未対応として報告する。Java のコマンド実行系列の上限と BE の連鎖コマンド上限は、公式仕様に記載された計数対象が異なることから、別の制御と推定した。 [Java 1.21.11](https://www.minecraft.net/en-us/article/minecraft-java-edition-1-21-11#game-rules) · [Java 1.20.3](https://www.minecraft.net/en-us/article/minecraft-java-edition-1-20-3) · [BE GameRule](https://learn.microsoft.com/en-us/minecraft/creator/scriptapi/minecraft/server/gamerule?view=minecraft-bedrock-stable)

## scoreboard の評価基準（#385）

JSONL の `command` 行は文法の形ごとに集計する。次の表は `scoreboard objectives add` の基準引数の値別の判定で、2つの文法形に共通する。対象は #385 のコーパス集計で観測した全30表記（465行、14本）。行数は表記別で、併記した表記もそれぞれ数えた。実装は保存済みの対応基準も読み直し、Java で作成したスコアがある場合はその値から加算する。

| コーパスの基準 | 行数 | 方式 | 根拠・制約 |
| --- | ---: | --- | --- |
| `dummy` | 409 | native / rewrite / runtime | BE の基準をそのまま使える。表示名の変換・コマンド実行文脈は文法形の判定を参照。 |
| `deathCount`、`custom:deaths` | 2、1 | runtime | プレイヤーの `entityDie`。 |
| `minecraft.custom:minecraft.leave_game`、`custom:leave_game` | 4、2 | runtime | `playerLeave`。サーバー停止時の通知と保存の順序は未確認。 |
| `minecraft.used:minecraft.carrot_on_a_stick`、`minecraft.used:minecraft.warped_fungus_on_a_stick` | 各3 | runtime | `itemUse`。非騎乗での空中使用を比較。騎乗時の消費・操作差は未確認。 |
| `mined:oak_log`、`mined:iron_ore`、`mined:wheat`、`mined:red_mushroom`、`mined:brown_mushroom` | 各1 | runtime | `playerBreakBlock`。Java でカウントされるモードを選び、鉄鉱石は採取可能なピッケルを要求する。 |
| `minecraft.used:minecraft.iron_pickaxe`、`used:stone_pickaxe` | 2、1 | approximation | `playerBreakBlock` の破壊直前の装備から採掘を数える。エンティティへの攻撃は対象外。 |
| `minecraft.custom:play_time`、`minecraft.custom:minecraft.sneak_time` | 1、3 | approximation | オンラインのプレイヤーと `isSneaking` を tick ごとに観測する。両版の姿勢判定と tick 内の更新時点には差があり得る。 |
| `trigger` | 14 | runtime | 固定版 BDS に Java と同じプレイヤー向け `/trigger` 入力はない。ランタイムのカスタムコマンド `/je2be:trigger <目的変数> [add\|set <値>]`（権限 Any、source のプレイヤー本人）で入力し、有効化・消費は #446・#416 と共有する。Java との照合は `scenarios/convert/trigger-input`（#724）。入力するコマンド名が Java と違うため、変換レポートで案内する。実クライアントのチャット入力と権限は #421 で確かめる。 |
| `minecraft.custom:minecraft.bell_ring` | 1 | impossible | 固定版 API に発音したことと発音者を返す鐘イベントがない。ブロックへの操作だけでは、当たった面や別の要因による発音を区別できない。 |
| `health` | 1 | impossible | `entityHealthChanged` は体力を返す。Java のスコアに含まれる現在の吸収量を返す API は固定版にない。 |
| `custom:damage_taken` | 1 | impossible | `entityHurt` のダメージだけから Java の軽減・吸収後の値と 1/10 単位の丸めを復元できない。 |
| `minecraft.used:zombie_spawn_egg` | 1 | impossible | ブロックへの使用とアイテム使用のイベントに分かれる。非消費の使用も含め、生成結果と操作したプレイヤーを対応づける API は固定版にない。 |
| `minecraft.custom:minecraft.jump` | 1 | impossible | ボタンや `isJumping` は入力を示す。Java が統計に加える離地を表すイベントは固定版にない。 |
| `minecraft.custom:minecraft.sprint_one_cm`、`minecraft.custom:minecraft.walk_one_cm` | 各2 | impossible | 位置差と姿勢は観測できるが、Java の移動区分、タイミング、丸めで集計した距離は得られない。 |
| `minecraft.custom:minecraft.crouch_one_cm`、`minecraft.custom:minecraft.walk_on_water_one_cm`、`minecraft.custom:minecraft.walk_under_water_one_cm`、`minecraft.custom:minecraft.swim_one_cm` | 各1 | impossible | Java の接地・水面・水中の排他的な判定と、その移動区分ごとの距離をイベントから復元できない。 |
| `minecraft.custom:minecraft.fly_one_cm`、`minecraft.custom:minecraft.fall_one_cm` | 各1 | impossible | 位置差から Java の空中移動の統計区分や着地時点の落下距離を復元できない。 |

`impossible` は固定版 API で同じ基準を再現する方式の判定。未対応の基準を追加するコマンドは診断の対象になり、変換前から保存されている目的には既存値のみを移す。Java と BDS の操作の比較は [実機記録](findings/05-コマンドの意味の違い/scoreboard-の評価基準-385.md) を参照。

## scoreboard の表示設定（#386）

`objectives setdisplay` の2形は、通常の `sidebar` / `list` の設定・切替・解除をそのまま出力し、`below_name`（旧版の `belowName`）を `belowname` に書き換える。Java 26.3 と BDS 1.26.66.1 で通常3スロットの目的 ID と既存スコアの保持を比較した。画面描画、並び順、旧版での意味はこの比較の対象外。

静的で書式なしの目的表示名、通常3表示スロット、`players display name` の別名は中核に保持し、値・trigger 状態と同じ確定世代へ保存する。目的の表示名は、identity を退避用の目的へ一時保持してから削除・再作成し、スコアとスロットを戻す。Java の保存データ・戻り値・成否との照合、BDS でのエンティティ／オフラインプレイヤーの identity・値の保持と再起動後の復元を実測した。

保持者の別名は中核に保存できるが、BDS の `ScoreboardIdentity.displayName` への代入は拒否される。BE の表示には元の保持者名を使い、台帳では近似とする。動的・書式付きの表示名は未対応として理由を出す。`sidebar.team.*`、hearts、numberformat、displayautoupdate は専用の描画を実装せず省略し、通常の数値表示を残す近似とする。構文拒否だけで全方式が不可能だとは判定していない。PM #564 の範囲に従い、これらの表示書式の実装は完了条件に含めない。画面描画は比較していない。

`players enable` は #446 の Java 正解との中核／BDS 照合を引き継ぐ。表示の再作成・再起動時にも trigger の値と有効化状態を保持する。[初回の直接書き換え実測](findings/05-コマンドの意味の違い/scoreboard-の表示設定-386.md)、[中核と投影の実測](findings/05-コマンドの意味の違い/386-score-display-runtime.md)を参照。

## 再生成と差分

固定サーバー資材に加え、JDK の `javap` を PATH に用意する。`commands.json` とレジストリに載らないテキスト操作の列挙を、データ生成に使った同じサーバー JAR から取得する。

```sh
npm ci
npm run setup:servers
npm run setup:mappings
npm run ledger:compatibility -- --out servers/compatibility
```

コーパスを利用できる環境では #15 と同じ ZIP を読み取り、2つの非公開ファイルを一時ディレクトリに作る。

```sh
npm run setup:grammars
scratch=$(mktemp -d /tmp/je2be-ledger.XXXXXX)
python3 -I scripts/survey_corpus.py /path/to/sample-map \
  --commands "$scratch/commands.jsonl" --definitions "$scratch/definitions.jsonl" \
  > "$scratch/inventory.json"
npm run ledger:compatibility -- --out "$scratch/generated" \
  --commands "$scratch/commands.jsonl" --definitions "$scratch/definitions.jsonl" \
  --previous docs/compatibility.jsonl
```

Java・BE を更新したら、固定バージョンと対応表を更新して資材のセットアップと実サーバーテストを再実行する。
出力の `compatibility-diff.json` は、キーの追加・削除と、方式・実装状況・欠落・担当・根拠の前後、および `measured` から別の確度へ下がった行（`confidenceDrops`）を一覧にする。`--previous` を指定した再生成で `confidenceDrops` が空でない場合は、`compatibility-diff.json` を書き出したうえでエラー終了する。意図的に確度を下げる場合のみ `--allow-confidence-drop` を指定する。
頻度の変化は `compatibility-summary.md` と行の `frequency`、入力の差は `compatibility-sources.json` で確認する。
確認後に `compatibility.jsonl`、`compatibility-summary.md`、`compatibility-sources.json` を `docs/` へ反映する。

## 人が決めた判定

[上書きファイル](compatibility-verdicts.jsonl) は1行1 JSON、キーは `family` と `id`。各キーは一度だけ書く。`method`、`implementation`、`issue`、`loss` は必要な欄だけ指定でき、省略した欄は機械判定を使う。`null` は明示的な上書き。各行に `evidence`（`confidence` は `measured` / `estimated` / `unconfirmed`、`source` は根拠、`scope` は確認範囲）を必ず記す。実測・推定・未確認の区別は [CLAUDE.md](../CLAUDE.md) に従う。

```json
{"family":"entity","id":"minecraft:example","method":"impossible","issue":106,"evidence":{"confidence":"unconfirmed","source":"Issue #106","scope":"調査対象の例"}}
```

生成器は既定でこのファイルを読み、`--verdicts FILE` で別の入力も指定できる。上書きは集計にも反映する。`compatibility-diff.json` は `--previous` がなくても出力し、`overrides.conflicts` に指定欄ごとの機械判定と上書き値、`overrides.missing` に生成元に存在しないキーの上書き行を残す。根拠の違いも出すため、差分は矛盾の自動判定ではなく確認対象である。消失キーは台帳に追加しない。

`setblock` の文法形は配置時の NBT の種類を区別しない。通常の配置と、看板・書見台・容器などの内容の対応範囲は [ブロックエンティティの調査](research/block-entity-nbt.md#配置時の-nbt)をあわせて参照する。

## clone・fill・setblock のモードの実測（#387）

Java 26.3 / BDS 1.26.66.1 の全121文法形を検査し、通常24形のネイティブ構文と具体的な配置結果を確認した。フィルタ付き clone は BE の引数順に書き換える。`clone move` の重複領域は BDS で移動しないため、静的に分かる重複は拒否し、実行時の原点による場合は警告する。[実機記録](findings/05-コマンドの意味の違い/clone-fill-setblock-387.md) に照合範囲と未比較の性質を記す。通常24形は `native` または `rewrite` とし、基本 setblock も今回の BDS 配置比較を根拠に更新した（実行文脈によってはランタイムを使う）。

残る97形には、strict、ディメンション指定 clone、fill のフィルタと追加モードの組合せがある。BDS に直接渡すと構文エラーになることは実測したが、それだけではランタイムを含めた再現不能の根拠にならない。PM の [#566 の判断](https://github.com/tapu18/mc-je2be-map-converter/issues/566#issuecomment-7362828238) に従い、ランタイムの実装と Java 正解との照合は段階2の [#574](https://github.com/tapu18/mc-je2be-map-converter/issues/574) で追跡する。これらの行は、実測した非対応理由と根拠を上書きに保存し、方式は `uninvestigated`、実装は `unknown` のままとする。実装済みの対応として数えない。

変換レポートは未対応の行を元の関数パス・行番号と理由付きで示す。`packages/bridge/src/block-placement-report.servers.test.ts` は97形それぞれについて、通常行と `execute ... run` 内の行をパックの収集から Markdown 出力まで通して検証する。
