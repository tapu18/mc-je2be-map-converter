# 配布マップの静的出力可否とランタイムの受け手（#47・#419）

[許諾台帳](world-permissions.md)に登録した作品（git 管理外の `worlds/`）を、本文や作者のIDを公開せずに集計する。調査用の配布マップを使う条件は[設計 6章](design.md#6-検証)。worktree では、本体のチェックアウトの `worlds/` のパスを渡す。ゲーム内で実行せず、ワールドも書き換えない。

```sh
npm ci
npm run setup:servers
npm run setup:mappings
npm run setup:grammars
python3 -I scripts/dump_commands.py worlds --definitions /tmp/definitions.jsonl > /tmp/commands.jsonl
npm run coverage:corpus -- /tmp/commands.jsonl /tmp/definitions.jsonl
```

入力は `dump_commands.py` のJSONL。調査対象を更新すると連番も変わるため、作品の識別子としては使わない。
入力本文は権利上リポジトリ・Issue・CIに含めない。出力には集計値と公式文法のリテラル・引数型だけを使い、
エラー文、引数値、関数やスコアの独自名は出さない。

## 数値の意味

行単位の出力可否は、変換器と同じ `rewriteCommand` で判定する。版は `selectCommandGrammar` で選ぶ。

- 無変更で出力／書換で出力：現在の書き換え実装がBEコマンドを返した行。BDSで全件実行した結果ではない。
- 未対応：パースできたが、現在の書き換え実装が出力できない行。将来ランタイムで実行できると実証した意味ではない。
- 構文不受理：選択した版のパーサが拒否した行。Javaのレジストリやパック内参照の検証は別途 `validate:commands` を使う。
- マクロ：実行時の値がないため未パース。#316 の型紙にかけた結果（3,630 行中 1,247 行が型紙、診断の理由ごとの行数・作品数）は [マクロ行の型紙化（#349）](research/macro-template-coverage.md)。文法なし：対象版の文法がない、版が不明、行。対応済みの版の文法が未導入なら、開始時に標準エラーへ警告する。範囲内で結果が異なる：候補の文法でパース結果が一致しない行。
- パース成功率の分母は「無変更＋書換＋未対応＋構文不受理」。マクロ・文法なし・範囲内で結果が異なる行は分ける。
- 出力可能率の分母は全行。警告ありは別欄に数え、警告付きの出力も分かるようにする。分母0は `-`。

ID対応表と省略状態の既定値は固定JE 26.3の資材を使用する。旧版のIDや状態との差も未対応に含み得る。
旧版のパーサが受理しても、最新の書き換え実装が扱えるとは限らない。未対応の頻度にはこの差も含まれる（#72）。

設計上の経路は別の表にする（design.md 5.4）。関数の行は出力可能な形でも全て `runtime-required`。
マクロ、BEコマンド1個に出力できないCBも `runtime-required`。パース不受理・文法なしは `unresolved`。
他のCBは `native-candidate` であり、隣接するチェーン全体を解析した最終経路ではない。
このツールの入力にはチェーンの接続情報がないため、チェーン単位の振り分けは算出しない。

`runtime-required` は設計上の経路であり、下記の現在の受け手の判定とも実行成功とも異なる。
ギミックの成立率や進行阻害、手修正、クリア確認は #69、製品としての出力物の検証は #68、
許可を得た作品での最終確認は #48で扱う。行の多い型だけで、進行上の重要性は決められない。

## ランタイムの受け手（#419）

作品ごとに「中核」「ホスト委譲」「扱えない行」と、扱える割合を追加出力する。分母は CB と関数の全行。
中核は正規化後の IR に対する `evaluatesInRuntime`、execute は `compileModifier` と NBT・item の拒否理由、
ホスト委譲は `rewriteNativeCommand` が BE 命令を返すかで判定する。看板・書見台・クリック、アイテムの `can_break`・`can_place_on` と落下ブロックは変換器と同じ準備処理も通す（#1175）。
ホストにない読み出し（例：`function with entity/block`、`loaded`・heightmap）を中核の実装だけで対応済みにしない。
中核で評価するセレクタは `entityTarget` で確認する。BE に渡す末尾命令のセレクタは書き換え器の判定を使う。

各行の主理由は判定順で最初の1件だけ。理由表の合計と「扱えない行」は一致する。
マクロは具体値を展開していないため判定不能として分け、扱える行へ加算しない。
構文・版が不明な行も扱える行へ加算しない。文法の候補の不一致は文法なしと同じ理由にまとめる。
関数呼び出しは呼び出し構文の受け手を数える。参照先の存在・呼び出し先の全行の対応を保証しない。

`tools/runtime-coverage.ts` の固定分類と受け持ち対応表を使う（2026-12-24 に open Issue とマイルストーンを確認、#900・#1175・#1276）。
対応表には開いている Issue だけを書く。マクロは未対応ではなく判定対象外として、受け持ちの代わりにその旨を出す。
BE で召喚できない種類（`UNSUMMONABLE`・対応表にない種類）の summon は、NBT の有無によらず種類の理由に分ける。
段階1・段階2を併記し、台帳の履歴上の担当（閉じた #90・#112 等）は使わない。
対応表にない理由は「受け持ちなし（Issue 化対象）」と出す。Issue の完了・分割時にはこの対応表も見直す。
`npm run coverage:owners`（読み取り専用、`gh` を使う）は、対応表の Issue が閉じた・見つからない・段階のマイルストーンと
食い違う場合と、表の形の誤り（段階と受け持ちの不整合、理由名の重複）を列挙し、終了コード 1 を返す。
同じ検査で [対応状況の概要](feature-status.md) の「予定」の列も読み、`段階1`〜`段階3`・`横断` の後に書いた `[#番号]` が
閉じた・見つからない・そのマイルストーンと食い違う場合、段階のない `[#番号]`、定義のない・使われない参照リンクを列挙する（#1175）。
対応表を直したら、`ownersCheckedOn`（出力にも載る）と本節の確認日も更新する。
理由は公開用の固定語彙へ丸めるため、同じ理由の中に複数の引数・NBT パスの未対応が含まれる。
入力由来のエラーメッセージ・名前・JSON キー・値は出さない。

定義 JSONL を第2引数に渡すと、predicate と進捗を行数と別の分母で作品ごとに集計する。
`readPredicate` → `predicateProblems`、`readAdvancementDefinition` のトリガー拒否を使う。
定義ファイル1個を1件とし、未対応の葉や進捗の基準が複数でも未対応定義は1件。
理由ごとは同じ定義の同一理由を1件にまとめる（理由の合計は定義数を超え得る）。
`equipment`・`effects`・`entity_scores` の未対応の形は専用の理由、他の predicate 条件は共通の理由にまとめ、#1021（段階2）を示す。
定義入力を省略した場合は「未集計」と表示する。定義だけを持つ作品も出力する。
抽出対象はコマンドと同じ ZIP 内のデータパック（内包 ZIP を含む）。ワールドの版で有効な `overlays` を重ね、同じパスは上の層だけを数え、その版が読まないディレクトリ名（`functions`／`function` など）は除く。
この規則は行と定義で共通で、変換器の読み込みをそのまま使う（`tools/select-pack-files.ts`、#1641）。
ワールドがなく版が決まらないパック単体では `overlays` を重ねず、`pack.mcmeta` の範囲に入る対応版のどれかが読むディレクトリを数える。
パックの有効化・パック間の上書き・参照解決は確認しない。
そのため、定義をコンパイルできても参照先の欠落・循環はこの指標の外であり、変換時の診断を併用する。
`--definitions` は既存ファイルを上書きせず作成する。定義の原文もコマンド同様、公開しない一時ファイルとして扱う。

「扱える」は意味の一致を保証しない。BE ネイティブの `dx` 境界差（#580、未確認）のように、
構文の受け手があっても Java と振る舞いが違う可能性がある。実行時の値・対象エンティティの種類・
リソース参照・チャンクの状態・予算・チェーンの成否・進行上の重要性・クリア可能性も判定しない。
全件を実サーバーで実行した率でも、互換性台帳の実測済み率でもない。

### 段階1が受け持つ型の未対応（#900）

段階1の範囲の処理（[設計 7章](design.md#7-進め方)）に抜けが残っていないかを確かめる欄。締めの合否には使わず、行数や割合の基準も置かない（所有者の判断、#1114・#1157）。
扱えない行のうち、主理由の受け持ちが段階1の Issue の行を数える。
使い方：行が出た理由は、受け持ちの Issue が進んでいるかを見る。段階1の範囲の処理が、段階2の理由や「受け持ちなし」に入っていないかは、理由の表と `--breakdown` で見る。
受け手の表の「うち段階1の受け持ち」「段階1の割合」（分母は作品の全行）と、続く理由ごとの表（行数・作品数）に出る。定義の表にも同じ欄がある。

2026-12-24 時点で、段階1の受け持ちが残る理由はない。`positioned over` は #683（段階2）に残る。
`experience`・`xp`（#550）とブロックタグの条件（`execute if/unless block #<タグ>`、#1275）は段階1で実装済みで、扱える行に数える。閉じた Issue は対応表に書けないため、受け持ちの行は作らない。

以下は処理単位で分ける前の記録。2026-12-19 の実測（20 作品・117,839 行）は 704 行（0.60%）・16 作品。#948 の行は 2026-12-20 に対応し、残った 39 行は段階1の受け持ちから外れた（`team=` 14 行は #758、BE に表す手段がない 25 行は変換レポートの理由だけ）。下の表は対応前の記録（summon のエンティティ種別は #964 で上位を対応し、落下ブロックと火の玉は #1212 で対応し、額縁は #1222 で対応し、残りは件数の少ない種類の #1213）。作品ごとの最大は 7.24%（925 行中 67 行）。

| 理由 | 受け持ち | 行数 | 作品数 |
| --- | --- | ---: | ---: |
| summon のエンティティ種別 | #964 | 160 | 11 |
| `attribute` | #961 | 137 | 7 |
| `rotate` と、`tp`・`tag`・`tellraw` の残りの形 | #948 | 128 | 7 |
| `random` | #947 | 69 | 4 |
| `bossbar` | #949 | 57 | 4 |
| `execute summon` | #963 | 56 | 3 |
| `damage` | #962 | 48 | 6 |
| `scoreboard` の `*` | #1060 | 18 | 6 |
| summon の `mannequin` | #1053 | 10 | 2 |
| `execute store … bossbar` | #949 | 7 | 5 |
| BE の上限（32,768 ブロック）を超える `fill`・`clone` | #1016 | 6 | 1 |
| 容器の NBT の一部 | #1059 | 6 | 4 |
| クリック | #910 | 2 | 1 |

読むときの注意：

- `random` は #947 で実装し、2026-12-20 の集計（同じ 20 作品・117,839 行）で 0 行になった。`random value` の 1 行は `execute on attacker`（`execute` の理由、#179）で残る。上の表は実装前の値。
- `bossbar` と `execute store … bossbar` は #949 で実装し、同じ 20 作品の集計（2026-12-20）で 0 行になった。#947・#948・#949 を合わせた後の全体は 441 行（0.37%）・16 作品。クリックの 2 行は受け持ちが段階2（#178）に移り、この欄に入らない。ほかの理由の行数は上の表と同じ。
- `execute summon` は #963 で実装した。対象の 56 行（3 作品）だけを集計し直すと、すべて扱える行になった（2026-12-21）。召喚できない種類を指す行は、`summon` と同じ種類の理由（#1222・#1213・#1053）に数える。
- BE の上限を超える `fill` は #1016 で分割して実行するようにした。上の 6 行はすべて `replace` 付きの `fill` で、扱える行に数える。分割できない `clone`・`hollow`・`outline` の超過は、この 20 作品にない。
- 容器の NBT の一部は #1059 の後に残った形（`Items` の説明など）で、受け持ちを段階2の #607 に移した（2026-12-23、#1175）。
- 受け持ちを段階2へ移すと、行が動かないままこの欄から消える。移すときは、設計 7章の区分（#1157）と合っているかを確かめる。
- 文法がない作品は全行を判定できず、0 行になる。抜けがないとは読まない。
- 範囲の大きさは、両端の座標の書き方が同じ（絶対どうし・`~` どうし）ときだけ判定する。実行時まで決まらない範囲は扱える行に数える。
- 行の受け手はあるが動作が違う段階1の作業は、この欄に出ない。容器のアイテムの補完 #906、防具立ての装備 #1014、粒子の表示だけが変わる `effect` の成否 #1119、召喚した mob の年齢 #915・#1029、LOAD ストラクチャーブロック #1067 など。

### 理由ごとの内訳（#611）

```sh
npm run coverage:corpus -- /tmp/commands.jsonl /tmp/definitions.jsonl --breakdown      # 各軸の上位10
npm run coverage:corpus -- /tmp/commands.jsonl --breakdown=20                          # 上位20
```

`--breakdown[=N]` を付けると、既定の出力の後に、扱えない行の理由ごとの行数・作品数と、次の3つの軸の上位 N 形を出す。
傘の理由（`execute`・`native`・`blockNbt`・`item` など）や受け持ちなしの理由の中で、どの形が多いかを確かめるために使う。

- 拒否箇所：失敗した execute ステップ、または末尾命令の全体の形。ランタイムの行の拒否種別（`executeStep`・`selectorArgument`・`executeTarget`・`entityStore` など、
  `LineRejection` の固定語彙）があれば前置する。拒否種別だけで箇所を持たない行は種別だけを出す。
- 末尾命令：`run` の先の命令名と、続くリテラル（例：`scoreboard players set`）。
- 修飾子：execute の各サブコマンド名と、続くリテラル（例：`if score`・`store result score`）。1行に同じ形が複数あっても1回と数える。

形は公式文法のリテラル、引数の型（`<minecraft:objective>` など）、セレクタの種別（`@s`・`@e` など）だけで作る。
セレクタの引数、スコア・関数・storage の名前、リソース ID、NBT、文字列、パーサの診断は出さない（`tools/coverage-corpus.test.ts`）。
マクロ・文法なし・構文不受理の行はパース前に判定するため形を持たず、「パース前に判定、形なし」の1行にまとめる。
上位 N を超える形は「他 k 形」に行数を合算する（作品数は形をまたいで重複するため出さない）。
内訳の数値もコーパス由来の集計であり、Issue には行数・作品数と形だけを書く。

## 過去の静的集計結果（2026-11-22、当時の実装）

当時の静的な行単位の出力可否。実行成功・チェーンの出力可否・クリア可能性ではない。

ID対応とブロック既定値は固定JE 26.3 の資材を使用。旧版のID・状態との差は未対応に含み得る。

| 区分 | 行数 | 無変更で出力 | 書換で出力 | 未対応 | 構文不受理 | マクロ | 文法なし | 範囲内で結果が異なる | パース成功率 | 出力可能率 | 警告あり |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 全体 | 115487 | 4955 | 11805 | 78494 | 58 | 3630 | 16455 | 90 | 99.94% | 14.51% | 2886 |
| cb | 3541 | 490 | 1315 | 1419 | 52 | 0 | 265 | 0 | 98.41% | 50.97% | 299 |
| fn | 111946 | 4465 | 10490 | 77075 | 6 | 3630 | 16190 | 90 | 99.99% | 13.36% | 2587 |
| map-0 | 603 | 77 | 180 | 330 | 0 | 16 | 0 | 0 | 100.00% | 42.62% | 96 |
| map-1 | 16564 | 0 | 0 | 0 | 0 | 114 | 16450 | 0 | - | 0.00% | 0 |
| map-2 | 33 | 2 | 31 | 0 | 0 | 0 | 0 | 0 | 100.00% | 100.00% | 0 |
| map-3 | 5 | 0 | 0 | 0 | 0 | 0 | 5 | 0 | - | 0.00% | 0 |
| map-4 | 2473 | 30 | 1847 | 502 | 0 | 4 | 0 | 90 | 100.00% | 75.90% | 53 |
| map-5 | 1309 | 187 | 467 | 655 | 0 | 0 | 0 | 0 | 100.00% | 49.96% | 42 |
| map-6 | 350 | 77 | 179 | 94 | 0 | 0 | 0 | 0 | 100.00% | 73.14% | 9 |
| map-7 | 343 | 47 | 86 | 210 | 0 | 0 | 0 | 0 | 100.00% | 38.78% | 15 |
| map-8 | 723 | 104 | 350 | 229 | 37 | 3 | 0 | 0 | 94.86% | 62.79% | 81 |
| map-9 | 501 | 77 | 193 | 226 | 0 | 5 | 0 | 0 | 100.00% | 53.89% | 3 |
| map-10 | 674 | 124 | 65 | 445 | 4 | 36 | 0 | 0 | 99.37% | 28.04% | 23 |
| map-11 | 3805 | 231 | 888 | 2681 | 5 | 0 | 0 | 0 | 99.87% | 29.41% | 603 |
| map-12 | 69092 | 919 | 1444 | 65625 | 1 | 1103 | 0 | 0 | 100.00% | 3.42% | 391 |
| map-13 | 925 | 152 | 77 | 563 | 2 | 131 | 0 | 0 | 99.75% | 24.76% | 34 |
| map-14 | 18 | 5 | 8 | 5 | 0 | 0 | 0 | 0 | 100.00% | 72.22% | 0 |
| map-15 | 1607 | 345 | 912 | 346 | 4 | 0 | 0 | 0 | 99.75% | 78.22% | 272 |
| map-16 | 10285 | 1486 | 3541 | 3195 | 0 | 2063 | 0 | 0 | 100.00% | 48.88% | 577 |
| map-17 | 2155 | 605 | 798 | 747 | 5 | 0 | 0 | 0 | 99.77% | 65.10% | 502 |
| map-18 | 4022 | 487 | 739 | 2641 | 0 | 155 | 0 | 0 | 100.00% | 30.48% | 185 |

設計上の経路（別集計、全行を分母）。関数は出力可能な行もランタイムへ。CBのnativeはチェーン確認前の候補。

| 経路 | 行数 | 全行比 |
| --- | ---: | ---: |
| native-candidate | 1805 | 1.56% |
| runtime-required | 97079 | 84.06% |
| unresolved | 16603 | 14.38% |

未対応の型（上位25、重複を除かず行数で集計。引数の値は掲載しない）

| 型 | CB | 関数 | 合計 |
| --- | ---: | ---: | ---: |
| `execute if entity <minecraft:entity> → data modify entity <minecraft:entity> <minecraft:nbt_path> merge value <minecraft:nbt_tag>` | 0 | 55366 | 55366 |
| `execute if score <minecraft:score_holder> <minecraft:objective> matches <minecraft:int_range> → function <minecraft:function>` | 1 | 2545 | 2546 |
| `execute on passengers → function <minecraft:function>` | 0 | 1920 | 1920 |
| `summon <minecraft:resource> <minecraft:vec3> <minecraft:nbt_compound_tag>` | 402 | 674 | 1076 |
| `function <minecraft:function>` | 203 | 769 | 972 |
| `data modify storage <minecraft:resource_location> <minecraft:nbt_path> append value <minecraft:nbt_tag>` | 0 | 970 | 970 |
| `execute if score <minecraft:score_holder> <minecraft:objective> matches <minecraft:int_range> → execute as <minecraft:entity> → data merge entity <minecraft:entity> <minecraft:nbt_compound_tag>` | 0 | 464 | 464 |
| `particle <minecraft:particle> <minecraft:vec3> <minecraft:vec3> <brigadier:float> <brigadier:integer> force <minecraft:entity>` | 2 | 434 | 436 |
| `data modify storage <minecraft:resource_location> <minecraft:nbt_path> set value <minecraft:nbt_tag>` | 0 | 408 | 408 |
| `function <minecraft:function> with storage <minecraft:resource_location> <minecraft:nbt_path>` | 0 | 379 | 379 |
| `data merge entity <minecraft:entity> <minecraft:nbt_compound_tag>` | 3 | 348 | 351 |
| `execute store result storage <minecraft:resource_location> <minecraft:nbt_path> int <brigadier:double> → scoreboard players get <minecraft:score_holder> <minecraft:objective>` | 0 | 338 | 338 |
| `execute as <minecraft:entity> → function <minecraft:function>` | 15 | 298 | 313 |
| `execute store result score <minecraft:score_holder> <minecraft:objective> → data get storage <minecraft:resource_location> <minecraft:nbt_path>` | 0 | 296 | 296 |
| `data modify storage <minecraft:resource_location> <minecraft:nbt_path> set from storage <minecraft:resource_location> <minecraft:nbt_path>` | 0 | 279 | 279 |
| `execute if entity <minecraft:entity> → execute at <minecraft:entity> → execute on origin → tp <minecraft:entity> <minecraft:vec3> <minecraft:rotation>` | 0 | 276 | 276 |
| `execute as <minecraft:entity> → particle <minecraft:particle> <minecraft:vec3> <minecraft:vec3> <brigadier:float> <brigadier:integer> force <minecraft:entity>` | 0 | 260 | 260 |
| `execute if score <minecraft:score_holder> <minecraft:objective> matches <minecraft:int_range> → function <minecraft:function> with storage <minecraft:resource_location> <minecraft:nbt_path>` | 0 | 254 | 254 |
| `advancement revoke <minecraft:entity> only <minecraft:resource_key>` | 0 | 245 | 245 |
| `execute if data storage <minecraft:resource_location> <minecraft:nbt_path> → tellraw <minecraft:entity> <minecraft:component>` | 0 | 244 | 244 |
| `data remove storage <minecraft:resource_location> <minecraft:nbt_path>` | 0 | 241 | 241 |
| `execute if entity <minecraft:entity> → function <minecraft:function>` | 1 | 216 | 217 |
| `kill <minecraft:entity>` | 2 | 210 | 212 |
| `execute as <minecraft:entity> → execute at <minecraft:entity> → function <minecraft:function>` | 46 | 148 | 194 |
| `execute if data storage <minecraft:resource_location> <minecraft:nbt_path> → function <minecraft:function>` | 0 | 188 | 188 |

この過去の静的集計には、その後の中核ランタイム実装を反映していない。現在の受け手は上記の手順で再集計する。
頻度は重複を含み、1本の生成コードが占める割合も大きいので、全作品への効果や進行の重要性とは分けて考える。
