# 対応状況の概要

Java 版のどの要素が統合版（BE）に移るかを、マップ作者・利用者・開発者が一目で確かめるための一覧。2026-12-13 時点の `main`（`f52f59a`）に基づき、「予定」の列と閉じた Issue の行は 2026-12-19（`15e7597`）に見直した。固定版は Java 26.3 / BDS 1.26.70.3、地形変換器は Chunker 1.21.0。

**まだ、配布マップをそのまま変換して遊べる段階ではない。** 2026-12-12 に所有者が実配布マップ 2 本を変換して試し、どちらも遊べなかった（[#888]）。今は、よく使われる機能を段階1として追加している。

## 読み方

| 現状 | 意味 |
| --- | --- |
| 対応済み | 主な使い方が動き、Java の記録と BDS の結果を比べた実測がある。残る差は「主な制限」に書く |
| 一部対応 | 動く形と動かない形がある、または近似になる |
| 未対応 | BE に移らない、または実行すると失敗する |

- **予定**：段階1は 1〜3 時間規模のマップ、段階2は対応範囲の拡大（[設計 7章](design.md#7-進め方)）。「横断」は段階に属さない改善。Issue の状態は変わるため、最新はリンク先で確かめる。
- **確度**：実測の根拠は「詳しく」のリンク先にある。対応の境界（どの形を受け付けるか）は、固定版の文法と対応表で `tools/runtime-coverage.ts` の判定に代表的なコマンドを通すか、変換器のコードを読んで確かめた。実行結果までは確かめていない点は「未確認」と書く。
- **見た目と操作感は、ほとんどが未確認**：照合の大半は画面のない BDS で行った。実クライアントでの確認は [#421]、見た目の比較は [#114] で扱う。
- **警告なし**と書いた制限は、変換レポートにも出ない。該当する仕掛けは作者が自分で確かめる必要がある。

### この文書の更新

手で管理する文書のため、次の決まりで古くなるのを防ぐ。

- **いつ・誰が**：現状の列が変わる機能を追加・変更した PR の担当者が、同じ PR で該当行を直す。段階の区切りでは PM が全行を見直し、冒頭の日付とコミットを更新する。
- **何を見て直すか**：
  - コマンド：`tools/runtime-coverage.ts`、`packages/core/src/command/rewrite-ir.ts` の `COMMANDS`、`packages/core/src/runtime/command.ts` の `runtimeFamilies`
  - データパック：`packages/converter/src/datapacks.ts`（要素ごとの読み取りは `datapack-resources.ts`、関数の行は `datapack-functions.ts`）、`packages/core/src/runtime/predicates.ts` の `runtimeConditions`、`packages/core/src/features/advancement/triggers.ts` の `runtimeTriggers`
  - ワールドとエンティティ：`packages/converter/src/` の `convert.ts`・`placed-entities.ts`・`initial-game-rules.ts`・`initial-world-settings.ts`・`saved-forceload.ts`
  - 警告の有無：`packages/converter/src/convert-report/`
  - 実測と予定：[実測結果の分類](findings.md)と GitHub の Issue
- 項目別の件数や方式はここに写さず、[互換性台帳の要約](compatibility-summary.md)を参照する。
- コマンドの形や NBT のキーごとの細かい非対応は[要素ごとの非対応と既知の誤差](compatibility/README.md)に置く。表は `npm run docs:compatibility` で作り直し、同じ PR に入れる（[手順](compatibility/README.md#再生成)）。

## 1. ワールド

細かい非対応：[ゲームルール](compatibility/commands.md#ゲームルール)、[スコアの評価基準](compatibility/commands.md#スコアの評価基準)、[保存エンティティの初期状態](compatibility/entities.md#召喚と保存エンティティの初期状態)、[警告コード](compatibility/warnings.md)

| 要素 | 現状 | 主な制限・誤差 | 予定 | 詳しく |
| --- | --- | --- | --- | --- |
| 地形・ブロック | 一部対応 | Chunker に任せる。個々のブロックの変換結果は検査しない。カスタムディメンションは移らない | カスタムディメンション：段階2 [#718] | [地形変換器の実測](findings/03-地形変換器-Chunker-1-21-0-Java-26-3-BE-1-26-60-形式/01-地形変換器-Chunker-1-21-0-Java-26-3-BE-1-26-60-形式.md)、[ブロック状態の差](findings/27-地形とコマンドのブロック状態の対応差-111/01-地形とコマンドのブロック状態の対応差-111.md) |
| 容器の中身 | 一部対応 | Chunker に任せる。名前・説明・エンチャント・耐久・本の文は残る。独自データ・本のクリック・`can_break`・壊れない設定などは失われ、書き方によっては容器の中身がすべて消える（警告あり）。容器の鍵は ID・名前・`custom_data` の条件なら再現する。バニラのルートテーブルは BE の同名の表になり、まだ開けていない容器が指すデータパックの表は、ワールドを読み込んだ時にランタイムが中身を作る（飾り壺は、1 回だけ抽選する表を BE の表に書き出す）。書見台の開いたページは見開き単位で移る（再現できないものは警告あり） | 段階1 [#906]、[#1132] | [容器のアイテムの実測](findings/03-地形変換器-Chunker-1-21-0-Java-26-3-BE-1-26-60-形式/842-容器のアイテム.md)、[書見台とルートテーブルの実測](findings/03-地形変換器-Chunker-1-21-0-Java-26-3-BE-1-26-60-形式/952-書見台のページとルートテーブル.md)、[保存済みの容器の実測](findings/04-Script-API/1132-saved-container-loot.md) |
| 額縁・絵画 | 一部対応 | 中身・向き・絵柄・絵画のタグは移る。額縁の透明化・固定、額縁と絵画の名前、額縁のタグは失われる。額縁の中のアイテムは容器の中身と同じデータが失われ、`can_break` などの書き方によっては額縁ごと消える（いずれも警告あり） | — | [額縁と絵画](findings/03-地形変換器-Chunker-1-21-0-Java-26-3-BE-1-26-60-形式/637-額縁と絵画.md)、[絵画のタグ](findings/03-地形変換器-Chunker-1-21-0-Java-26-3-BE-1-26-60-形式/1299-保存済みの絵画のタグ.md) |
| 保存スコア | 一部対応 | 目的・値・対応する評価基準を移す。体力など未対応の基準は増えなくなり、ハート表示は数値になる（いずれも警告あり）。再配置しないエンティティのスコアは移らない | 段階2 [#810] | [評価基準](findings/05-コマンドの意味の違い/scoreboard-の評価基準-385.md)、[保持者](findings/27-地形とコマンドのブロック状態の対応差-111/12-エンティティとプレイヤーのスコア保持者-331.md) |
| 保存チーム | 未対応 | 所属・色・味方への攻撃などの設定が失われる（警告あり） | 段階2 [#758] | [設計 5.10](design.md#510-ワールドへの書き戻し) |
| 保存 storage | 対応済み | 数値の型を保って移す。BE が強制終了すると、直前の保存より前に戻ることがある | 段階2 [#392] | [storage の操作](findings/22-execute-の追加修飾句-134/11-storage-の各操作と文字列化-384.md)、[強制終了後の復元](findings/27-地形とコマンドのブロック状態の対応差-111/15-確定世代の強制終了-部分書き込み-容量-200.md) |
| 保存エンティティ | 一部対応 | 位置・向き・タグ・名前・装備などを初回起動時に再配置する。乗っているエンティティ、落下アイテム、カスタムディメンションの個体は移らない。大きさ（`scale`）は標準に戻る（警告あり） | 段階2 [#668]、[#802] | [再配置の実測](findings/18-変換前に配置したエンティティの復元-89/01-変換前に配置したエンティティの復元-89.md)、[初期状態の台帳](entity-initial-state.md) |
| 保存済み `forceload` | 一部対応 | 10 領域・合計 300 チャンクまで。超えた分は省く（警告あり）。コマンドブロック、保存エンティティのあるチャンクを優先する | — | [forceload の実測](findings/03-地形変換器-Chunker-1-21-0-Java-26-3-BE-1-26-60-形式/652-保存済み-forceload.md)、[選定の実測（#866）](findings/03-地形変換器-Chunker-1-21-0-Java-26-3-BE-1-26-60-形式/866-保存済み-forceload-の選定.md) |
| 初期ゲームルール | 一部対応 | BE に相当するルールを移し、止めてあるスポナーも再現する。`raids`・`max_entity_cramming` などは対応先がなく、Java の既定値から変えた場合に、進行への影響で要対応と注意に分けて理由を出す | 段階2 [#1017] | [ゲームルールの実測](findings/03-地形変換器-Chunker-1-21-0-Java-26-3-BE-1-26-60-形式/638-初期ゲームルール.md)、[判定](compatibility-ledger.md#ゲームルールの判定318) |
| 初期ゲームモード・難易度・時刻・天候 | 対応済み | 難易度のロックは移らない（警告あり）。専用サーバーでは `server.properties` の難易度が優先された | — | [ワールド設定の実測](findings/03-地形変換器-Chunker-1-21-0-Java-26-3-BE-1-26-60-形式/654-初期ワールド設定.md) |
| ワールドボーダー | 未対応 | 保存された範囲の制限は失われる。既定から変えてあれば警告する（段階的な縮小・拡大の途中も含む） | `worldborder` コマンド：段階2 [#388] | [保存形式の実測](findings/03-地形変換器-Chunker-1-21-0-Java-26-3-BE-1-26-60-形式/867-ワールドボーダー.md) |
| カスタムボスバー（保存済み） | 未対応 | 失われる。警告なし | 段階2 [#657] | [#657] |
| 同梱リソースパック | 未対応 | 独自のテクスチャ・モデル・フォント・音は移らない（警告あり） | 段階2 以降 | [設計 8章](design.md#8-未決事項とリスク) |
| ワールドに保存した構造物 | 一部対応 | LOAD ストラクチャーブロックの名前の切り替え・赤石での起動と、`place template` で配置できる。LOAD では構造物の中のエンティティ、容器の中身と鍵、書見台の本も復元する。`place template` ではこれらが、どちらでも水が失われる（警告あり） | 段階2 [#1071] | [#908] |

## 2. データパック

細かい非対応：[移さない定義](compatibility/datapacks.md#変換する定義)、[マクロ](compatibility/datapacks.md#マクロ)、[進捗のトリガー](compatibility/datapacks.md#進捗)、[`predicate`](compatibility/datapacks.md#predicate)

| 要素 | 現状 | 主な制限・誤差 | 予定 | 詳しく |
| --- | --- | --- | --- | --- |
| 関数・関数タグ（`load`・`tick`） | 対応済み | すべてランタイムで実行する。対応していない行だけが失敗し、後ろの行は続く。コマンドブロックとの tick 内の順序は Java と異なる。実行位置は Java と同じくワールドの初期地点。初期地点が別ディメンションのワールドでは、ディメンションが Java と違う | 段階2 [#938] | [データパックの照合](findings/28-データパックだけで動く仕掛けのランタイム照合-361/01-データパックだけで動く仕掛けのランタイム照合-361.md)、[tick 内の順序](findings/28-データパックだけで動く仕掛けのランタイム照合-361/440-schedule-tick-order.md) |
| マクロ | 一部対応 | 値によってコマンドの形や引数の区切りが変わる行は動かない。値によらず失敗する行は警告する。値によって失敗する行には、警告が出ないものがある | 段階2 [#615] | [マクロの照合](findings/33-マクロを使う仕掛けのランタイム照合-374/01-マクロを使う仕掛けのランタイム照合-374.md)、[型紙化の調査](research/macro-template-coverage.md) |
| 対象の版（1.20.4〜26.3） | 一部対応 | 旧版の書き方は新しい形に直してから変換する。直せない書き方は警告する | 段階2 [#824] | [版別の文法](command-versions.md) |
| 進捗 | 一部対応 | 基準・報酬関数・`advancement` コマンドは動く。自動達成は `tick`・`location`・`inventory_changed`・`using_item`・`consume_item`・エンティティとの操作・戦闘・トーテム・道具の消耗・ブロックの使用など 14 種類。報酬のうち関数以外と、プレイヤーの達成済みの記録は移らない | 段階2 [#176] | [手動の付与](findings/05-コマンドの意味の違い/412-manual-advancements.md)、[自動達成](findings/04-Script-API/413-advancement-evaluation.md)、[戦闘](findings/04-Script-API/667-combat-triggers-and-item-components.md)、[トーテム・耐久・ブロック使用](findings/04-Script-API/897-totem-durability-and-block-use.md) |
| `predicate` | 一部対応 | 条件の組み合わせ、乱数、スコア、位置・ブロック、エンティティの種類・装備・効果などの主な項目を評価する。バイオーム・明るさ・構造物・プレイヤー以外の種類ごとの条件は未対応 | 段階2 [#1021] | [主要条件](findings/59-predicate-414/README.md)、[装備・効果・スコア](findings/59-predicate-414/582-equipment-effects-scores.md) |
| `loot_table` | 一部対応 | `loot give`・`insert`・`spawn`・`replace` と、容器への `data modify … LootTable set value` が、データパックのルートテーブルを評価してアイテムを渡す。個数・名前・説明文・独自データ・コンポーネント・エンチャントの指定・耐久値・本のページの修飾子に対応し、ほか（`enchant_randomly` など）は警告して適用しない。バニラのテーブル、`kill`・`mine`・`fish` は未対応。ブロックの破壊・モブ・釣り・容器の中身は BE のまま | 段階2 [#1013]・[#1040]・[#185]・[#186]・[#187] | [loot の実測](findings/05-コマンドの意味の違い/894-loot.md) |
| 関数以外のタグ | 一部対応 | エンティティ種別のタグはセレクタで使える。ブロックのタグ（`#logs` など）は条件にも `fill … replace` にも使えない | 段階2 [#683]、[#607] | [種別タグの実測](findings/05-コマンドの意味の違い/581-runtime-selector-rotation-level-type-tags.md) |
| `recipe` | 一部対応 | 定形・不定形のうち、材料と結果を同じ品・個数・配置で写せるものを BE のレシピにする。結果にコンポーネントがあるもの、候補が複数の材料、ほかのレシピと材料が重なるものなどは作れず、要対応として警告する。結果にコンポーネントがあるものは、Tier3 の書き直しで材料との交換にできる（[#1044 の実測](findings/05-コマンドの意味の違い/1044-craft-list.md)）。`recipe give`・`take` は、バニラと変換したレシピで動く。精錬・鍛冶台・石切台と、進捗の報酬による解放は未対応 | 段階2 [#718] | [変換の実測](findings/05-コマンドの意味の違い/1043-recipe-conversion.md)、[`recipe` の実測](findings/05-コマンドの意味の違い/896-recipe.md) |
| `structure` | 一部対応 | `place template` から参照される構造物を同梱する。チェストなどのブロックエンティティ、エンティティ、水を含む構造物は移らない（警告あり） | 段階2 [#1071]、[#718] | [構造物](compatibility/datapacks.md#構造物) |
| `item_modifier`・`dimension`・`dimension_type` | 未対応 | 移さない（警告あり）。`item modify` も失敗する | 段階2 [#718] | [#718] |
| その他の定義（`enchantment`・`dialog` など） | 未対応 | 移さない。ディレクトリ名を警告する | 段階2 [#718] | [#718] |
| `pack.mcmeta` | 一部対応 | 版とオーバーレイを読む。バニラの定義を無効にする `filter` は効かない（警告あり） | — | [#858] |

## 3. コマンドとランタイム

細かい非対応：[コマンド一覧](compatibility/commands.md#コマンド一覧)と[形ごとの表](compatibility/commands.md#コマンドごとの形)、[`execute`](compatibility/commands.md#execute-の修飾句と条件)、[セレクタ](compatibility/commands.md#セレクタ)、[既知の誤差](compatibility/commands.md#既知の誤差)、[`data` と仮想 NBT](compatibility/entities.md#data-と-nbt-の条件)、[アイテムのコンポーネント](compatibility/items-and-text.md#アイテムのコンポーネント)

BE のコマンド 1 個で表せるものは書き換え、それ以外は生成パックのランタイムで実行する。

表の「実行すると失敗する」は、データパックの関数とランタイムで動くチェーンの場合。どちらにも移せないコマンドブロックには Java の文がそのまま残り、BE でどう動くかは未確認。どちらも変換レポートに出るが、マクロ行では、値によって失敗する場合に出ないものがある。

| 要素 | 現状 | 主な制限・誤差 | 予定 | 詳しく |
| --- | --- | --- | --- | --- |
| コマンドブロックとチェーン | 一部対応 | BE コマンドで済まないチェーンは丸ごとランタイムへ移す。移したチェーンの成否を読む比較器は点灯しない場合がある（警告あり）。分岐・合流・ループするチェーンは未対応 | 段階2 [#463]、[#876] | [チェーンの起動](findings/27-地形とコマンドのブロック状態の対応差-111/10-変換したコマンドブロックのチェーン起動-321.md)、[ランタイム起動の照合](findings/34-コマンドブロックからランタイムを起動する仕掛けの照合-375/01-コマンドブロックからランタイムを起動する仕掛けの照合-375.md)、[設計 5.4](design.md#54-出力先の決定) |
| `execute` | 一部対応 | 主な修飾句・条件・`store` は動く。`on target`・`on attacker` は `interaction` のクリックだけ。`summon` は `summon` と同じ種類を召喚できる。`positioned over`、`if block #タグ` は動かない。`if data block` は容器の `Items` と飾り壺の `item` など、`store … block` は容器の `Items` と看板のワックスだけ | 段階2 [#683] | [修飾句](findings/22-execute-の追加修飾句-134/01-execute-の追加修飾句-134.md)、[条件](findings/35-execute-if-unless-の条件-377/01-execute-if-unless-の条件-377.md)、[ワールドの読み取り](findings/35-execute-if-unless-の条件-377/02-ランタイムのワールド読み取り-470.md)、[`on`](findings/39-execute-on-の関係参照-378/01-execute-on-の関係参照-378.md)、[クリック関係](findings/04-Script-API/1064-interaction-click-relations.md)、[`summon`](findings/05-コマンドの意味の違い/963-execute-summon.md) |
| セレクタ | 一部対応 | `scores`・`tag`・`predicate`・`advancements`・範囲などを評価する。`nbt=` はプレイヤーの持ち物・手持ち・装備、落下アイテム、接地などを読み、名前・説明などのコンポーネントやプレイヤー以外の持ち物は読めない。`team=` は保存済みの所属を評価できない | 段階2 [#492]、[#758] | [範囲](findings/05-コマンドの意味の違い/577-runtime-selector-volume.md)、[`nbt=`](findings/52-落下アイテムと接地の-NBT-セレクタ-482/01-落下アイテムと接地の-NBT-セレクタ-482.md)、[持ち物](findings/52-落下アイテムと接地の-NBT-セレクタ-482/893-player-item-selectors.md) |
| `function`・`return` | 対応済み | `with entity` は仮想 NBT で読めるパス、`with block` は容器の `Items` だけ使える | 段階2 [#492] | [戻り値](findings/05-コマンドの意味の違い/468-function-no-return.md)、[`with entity`](findings/33-マクロを使う仕掛けのランタイム照合-374/465-function-with-entity.md) |
| `schedule` | 対応済み | 予約は再起動後も残る | — | [保存と再起動](findings/21-schedule-の保存-再起動-123/01-schedule-の保存-再起動-123.md) |
| `scoreboard`・`trigger` | 一部対応 | 値の演算、主なイベントの評価基準、表示場所の設定は動く。`health` などの基準、数値書式、`*` の一括指定は未対応。`trigger` の入力方法は「5. UI・演出・出力」を参照 | 段階1 [#1060]、段階2 [#810]、[#787] | [評価基準](findings/05-コマンドの意味の違い/scoreboard-の評価基準-385.md)、[表示設定](findings/05-コマンドの意味の違い/386-score-display-runtime.md) |
| `data`（storage） | 対応済み | `compute` は未対応。`from block` は容器の `Items` と飾り壺の `item` だけ | 段階2 [#552] | [storage の操作](findings/22-execute-の追加修飾句-134/11-storage-の各操作と文字列化-384.md) |
| `data`（エンティティ、仮想 NBT） | 一部対応 | 位置・向き・速度・UUID・名前・タグ・火・体力・mob の無敵・所有者（投射物・ペット・落下アイテム）・拾得遅延・落下アイテムと mob の `Age`・一部の装備とアイテムを読み書きする。表示エンティティの文字・アイテム・変形なども書ける（回転を含む行列は不可）。NBT 全体の読み取りは未対応 | 段階2 [#492] | [対象とパスの調査](research/data-entity-nbt.md)、[読み取り](findings/27-地形とコマンドのブロック状態の対応差-111/16-エンティティ-NBT-の読み取り-345.md)、[書き込み](findings/36-仮想-NBT-の書き込みと-execute-store-380/01-仮想-NBT-の書き込みと-execute-store-380.md)、[体力・所有者など](findings/37-名前-タグ-火-接地とフラグの仮想-NBT-381/892-health-owner-pickup.md)、[`Age`](findings/37-名前-タグ-火-接地とフラグの仮想-NBT-381/970-entity-age.md)、[`data`・`Tags` の追加と統合](findings/37-名前-タグ-火-接地とフラグの仮想-NBT-381/946-data-tags-list-edits.md)、[表示エンティティ](findings/40-表示エンティティの変形-表示設定-仮想-NBT-383/890-display-nbt-writes.md) |
| `data`（ブロック） | 一部対応 | [容器の `Items`](compatibility/commands.md#容器の中身) を読み書きし、`execute if data block`・`execute store … block` にも使える。飾り壺の `item` は読むだけ。つながった大きいチェスト、名前や説明の読み取り、容器以外の NBT は未対応 | 段階2 [#607] | [容器の実測](findings/04-Script-API/889-container-nbt.md)、[ブロックエンティティの調査](research/block-entity-nbt.md) |
| アイテム操作（`give`・`clear`・`item`） | 一部対応 | 名前・説明・エンチャント・署名済みの本・独自データ・損傷・`unbreakable`・`can_break`・`can_place_on` は使える。`custom_model_data`・光沢の指定は見た目を変えず、条件で比べる値だけ残す。属性・食べ物などの働きは失われるが、アイテムは渡る（警告あり）。積み重なるアイテムの独自データは説明の見えない部分に入れる（実クライアントでの見え方は #901 で確認）。`item modify` は失敗する | 段階1 [#1014]、段階2 [#180] | [アイテム命令](findings/04-Script-API/417-item-commands.md)、[コンポーネント](findings/04-Script-API/895-item-components.md) |
| ブロック操作（`setblock`・`fill`・`clone`） | 一部対応 | 文のある看板、本を載せた書見台、中身入りの容器は置ける。ほかの NBT 付きの設置は未対応。`strict` も未対応 | 段階2 [#574]、[#607] | [3コマンドの調査](findings/05-コマンドの意味の違い/clone-fill-setblock-387.md)、[看板](findings/51-コマンドで設置した看板の文-494/01-コマンドで設置した看板の文-494.md)、[書見台](findings/50-コマンドで置く書見台-495/01-コマンドで置く書見台-495.md) |
| `tp`・`kill`・`tag`・`effect`・`gamemode`・`time`・`weather`・`difficulty`・`spawnpoint` | 一部対応 | 基本の形は動く。リスポーン時の向き、一部の効果は未対応。粒子の表示だけが変わる `effect give` や、コマンドブロックに残る `effect give` の成否が Java と違う | 段階1 [#1119]、[#1120] | [`kill`・`tag`・`tp`](findings/27-地形とコマンドのブロック状態の対応差-111/17-kill-tag-teleport-をコマンドブロックに残す経路-346.md)、[`effect`](findings/27-地形とコマンドのブロック状態の対応差-111/07-ステータス効果の付与-解除-319.md) |
| `gamerule`・`forceload` | 一部対応 | BE に相当するルールを変更・照会できる（`locator_bar` の照会を除く）。相当するルールがなく影響の小さい設定は成功だけさせる。`forceload` は絶対座標で 100 チャンク未満、最大 10 領域 | 段階2 [#684]・[#1017] | [判定](compatibility-ledger.md#ゲームルールの判定318)、[`forceload`](findings/05-コマンドの意味の違い/462-forceload.md) |
| `attribute` | 一部対応 | 全部の形と 40 属性の成否・結果値・保存は動く。最大体力・移動速度・攻撃力・防具・落下ダメージなど 9 属性はゲームの動きにも反映する（届く距離は短くする方、安全な落下距離は長くする方だけ）。残り 31 属性は値だけを保持し、レポートに出る。召喚・保存データの `attributes` は未対応 | 段階1 [#1205]、[#1206] | [成否・結果値・反映](findings/05-コマンドの意味の違い/961-attribute.md) |
| `experience`・`xp` | 一部対応 | `add`・`set`・`query` と負の points は、Java の float の進捗まで含めて Java と同じ値・結果になる。BE は 24791 レベルまでしか持てず、超える行は失敗する。全部のブロックを BE で実行できるチェーンの `add` は BE の `xp` のままで、レベルの増減でレベル内のポイントが四捨五入になる | 段階1 [#550] | [Java と BE の値](findings/05-コマンドの意味の違い/550-experience.md) |
| `damage` | 一部対応 | 標準の 51 種の成否・量・無敵時間・難易度の補正・ノックバックは Java と同じ。`generic` など 5 種は死亡メッセージが変わる。データパック独自の種別は行が失敗する | 段階2 [#1207] | [種別と原因の対応・残る差](findings/05-コマンドの意味の違い/962-damage.md) |
| `random` | 一部対応 | `random value`・`roll`（範囲だけを指定する形）と `random reset *` が動く。値の並びは Java と違う。乱数列の名前・シードを指定した形は失敗し、レポートに出る | — | [範囲・成否・出力](findings/05-コマンドの意味の違い/947-random.md) |
| `rotate` | 対応済み | 角度・`facing <位置>`・`facing entity` が動く。mob と marker のピッチは保てない。防具立ては、後から `tp` で向きを変えるとピッチが戻る | 段階2 [#603]、[#604] | [実測](findings/05-コマンドの意味の違い/948-rotate-and-random-selection.md) |
| `bossbar` | 一部対応 | 全部の形と `execute store … bossbar` の成否・結果値・保存は Java と同じ。表示は、名前と █ を並べた文字をアクションバーに出す近似。`title … actionbar` の文を出している間は見えない | — | [成否・結果値・保存・表示](findings/05-コマンドの意味の違い/949-bossbar.md) |
| `spectate` | 一部対応 | 成否・追従・解除とプレイヤーの位置は Java と同じ。視点は、対象の目の位置に置いたカメラで近似する。モブ固有の画面効果と、操作による対象の切り替えは再現しない。実クライアントでの見え方は #901 で確認 | — | [成否・追従・解除・カメラ](findings/05-コマンドの意味の違い/1137-spectate.md) |
| `team`・`ride`・`spreadplayers`・`worldborder`・`enchant`・`msg` など | 未対応 | 実行すると失敗する | 段階2 [#388]、[#179] | [台帳](compatibility-ledger.md) |
| サーバー管理用のコマンド（`ban`・`op` など） | 未対応 | 実行すると失敗する | 段階2 [#389] | [#389] |
| 実行量の上限 | 一部対応 | 1 回の実行で分岐 250（`load` は 10,000）を超えた処理は止まる。大量のエンティティを毎 tick 回すマップは遅くなるか止まる | 横断 [#877] | [上限の実測](findings/08-性能/682-tick-budget.md) |

## 4. エンティティ

細かい非対応：[種類](compatibility/entities.md#種類)、[召喚時の NBT](compatibility/entities.md#召喚と保存エンティティの初期状態)、[`data` と仮想 NBT](compatibility/entities.md#data-と-nbt-の条件)、[代替エンティティの近似](compatibility/entities.md#代替エンティティの近似)

| 要素 | 現状 | 主な制限・誤差 | 予定 | 詳しく |
| --- | --- | --- | --- | --- |
| 通常のエンティティの `summon` | 一部対応 | BE にある種類を、タグ・向き・名前・装備・年齢つきで召喚できる。幼体が出る割合も Java に合わせる。落下アイテム・絵画・効果の雲・三叉槍・シュルカーの弾・落下ブロック・火の玉は別の方法で召喚する。木の種類別のボートはオークになる。額縁・小さい火の玉などは召喚できない。`Passengers` は省く | 段階1 [#909]、[#915]、[#1222]、段階2 [#668]、[#879]、[#1213] | [BE が拒む種類](findings/05-コマンドの意味の違い/964-summon-types.md)、[落下ブロックと火の玉](findings/05-コマンドの意味の違い/1212-falling-block-fireball.md)、[NBT なし](findings/57-NBT-のない-summon-449/01-NBT-のない-summon-449.md)、[タグと向き](findings/05-コマンドの意味の違い/459-summon-tags-rotation.md)、[装備](findings/60-summon-の装備-671/01-summon-の装備-671.md)、[幼体](findings/37-名前-タグ-火-接地とフラグの仮想-NBT-381/1029-summoned-babies.md) |
| 無敵・AI 停止・消音・ポーズなどの状態 | 未対応 | 設定を省いて召喚・再配置する（警告あり）。透明化は防具立てだけ、重力なしは防具立て・落下アイテム・落下ブロック・三叉槍・シュルカーの弾だけ再現する | 段階2 [#182] | [初期状態の台帳](entity-initial-state.md) |
| `marker` | 対応済み | 専用の見えないエンティティに置き換え、`data`・タグ・UUID を保つ。縦の向きに差が残る。クライアントで見えないことは未確認 | 段階2 [#603] | [代替方式](findings/53-marker-の代替と仮想-NBT-484/01-marker-の代替と仮想-NBT-484.md)、[ランタイム](findings/53-marker-の代替と仮想-NBT-484/02-marker-runtime-500.md) |
| `interaction` | 一部対応 | 当たり判定とクリックの記録を再現する。大きさは変換時にわかる値だけ。実クライアントの右クリックと反応音は未確認 | 段階1 [#421] | [ランタイムの実測](findings/04-Script-API/491-interaction-runtime.md) |
| `text_display` | 一部対応 | 文字・背景・等倍の拡大を近似し、`data` による書き換えを反映する。スコアとセレクタは書いた時点の値になる（Java と同じ）。不透明度・折り返し・補間は再現しない。見た目は未確認 | 段階2 [#659]、[#825] | [召喚](findings/40-表示エンティティの変形-表示設定-仮想-NBT-383/461-summon-initial-nbt.md)、[保存済みの個体](findings/40-表示エンティティの変形-表示設定-仮想-NBT-383/640-saved-displays.md)、[書き換え](findings/40-表示エンティティの変形-表示設定-仮想-NBT-383/890-display-nbt-writes.md) |
| `item_display`・`block_display` | 一部対応 | 石・原木・ダイヤの剣など 13 種類のモデルだけ描画を割り当てる。ほかは位置・タグ・NBT だけを保つ（画面には出ない見込み、未確認）。`data` でアイテムやブロックを変えると、生成済みのモデルに切り替わる。回転と補間、召喚後の変形の変更は描かない | 段階2 [#874]、[#824] | [生成モデル](findings/40-表示エンティティの変形-表示設定-仮想-NBT-383/658-display-models.md)、[設計 5.8](design.md#58-代替エンティティ) |
| 機械生成のアニメーション（Animated Java など） | 未対応 | 表示エンティティの変形を大量に更新する形は動かない | 段階2 [#880] | [設計 5.8](design.md#58-代替エンティティ) |

## 5. UI・演出・出力

細かい非対応：[テキスト](compatibility/items-and-text.md#テキスト)、[クリック](compatibility/items-and-text.md#クリック)、[効果・粒子・音の ID](compatibility/items-and-text.md#対応する-id-がないもの)、[警告コード](compatibility/warnings.md)

| 要素 | 現状 | 主な制限・誤差 | 予定 | 詳しく |
| --- | --- | --- | --- | --- |
| `tellraw`・`title` の文章 | 一部対応 | 文字・翻訳・スコア・名前・基本の書式を出せる。16 進の色は近い 16 色にする。storage・エンティティ・ブロックの値を表示する `nbt` 成分は、実行時に値を読んで出す。仮想 NBT で読めない値と、クリックの選択肢を変換時に決められない文は行ごと失敗する。フォントは落とす | マクロの行：段階2 [#942] | [テキスト成分](text-components.md) |
| チャットのクリック | 一部対応 | 押せる文字の代わりに、選択肢のフォームを開く。使えるのは `run_command` の `trigger`・`function`・`setblock`・`execute`。`open_url` は URL を文字で出す。文の中に値が入るマクロの行は未対応 | 段階2 [#178] | [チャットとフォーム](findings/04-Script-API/416-tellraw-click-runtime.md) |
| 看板のクリック | 一部対応 | 検証できた命令を、看板を押したときに直接実行する。命令以外のクリック操作は未対応 | 段階2 [#178] | [看板のクリック](findings/58-tellraw-のクリック命令と-BE-の代替入力-415/03-看板のクリック命令の実行文脈とBEの対応-589.md) |
| `/trigger` の入力 | 一部対応 | BE では `/je2be:trigger <名前>` と入力する。マップ内の案内は自動では直らない（警告あり） | 段階1 [#421]、段階2 [#884] | [入力の実測](findings/04-Script-API/724-player-trigger-input.md) |
| ホバー | 未対応 | 文字は出るが、重ねたときの説明は落とす（警告あり） | 段階2 [#184] | [テキスト成分](text-components.md#成分ごとの扱い) |
| サイドバーなどのスコア表示 | 一部対応 | 目的名と数値を出せる。チーム別の表示欄、ハート表示、保持者の別名は反映しない | 段階2 [#787]、[#810] | [表示設定](findings/05-コマンドの意味の違い/386-score-display-runtime.md) |
| 音 | 一部対応 | バニラの音の多くを対応表で置き換える。音のカテゴリは落とす。独自の音と `stopsound` は未対応。聞こえ方は未確認 | 段階2 [#189]、[#388] | [ID 対応表の出典](id-mapping-sources.md)、[台帳](compatibility-ledger.md) |
| 粒子 | 一部対応 | 1 個をその場に出す形だけ近い粒子に置き換える。色・個数・拡散・速度・表示対象のどれかを指定した行は失敗する | 段階2 [#135]、[#147]、[#188] | [#135] |
| 変換レポート | 一部対応 | 移せない箇所を Java の座標・ファイル・行と理由つきで Markdown と JSON に出す。この一覧で「警告なし」とした欠落は出ない。警告がないことは動作の保証ではない | — | [設計 5.11](design.md#511-変換レポート)、[集計の実測](findings/10-変換の通し-Java-26-3-Chunker-1-21-0-BDS-1-26-63-1/643-report-summary.md) |

[#114]: https://github.com/tapu18/mc-je2be-map-converter/issues/114
[#135]: https://github.com/tapu18/mc-je2be-map-converter/issues/135
[#147]: https://github.com/tapu18/mc-je2be-map-converter/issues/147
[#176]: https://github.com/tapu18/mc-je2be-map-converter/issues/176
[#177]: https://github.com/tapu18/mc-je2be-map-converter/issues/177
[#178]: https://github.com/tapu18/mc-je2be-map-converter/issues/178
[#179]: https://github.com/tapu18/mc-je2be-map-converter/issues/179
[#180]: https://github.com/tapu18/mc-je2be-map-converter/issues/180
[#182]: https://github.com/tapu18/mc-je2be-map-converter/issues/182
[#184]: https://github.com/tapu18/mc-je2be-map-converter/issues/184
[#185]: https://github.com/tapu18/mc-je2be-map-converter/issues/185
[#186]: https://github.com/tapu18/mc-je2be-map-converter/issues/186
[#187]: https://github.com/tapu18/mc-je2be-map-converter/issues/187
[#188]: https://github.com/tapu18/mc-je2be-map-converter/issues/188
[#189]: https://github.com/tapu18/mc-je2be-map-converter/issues/189
[#388]: https://github.com/tapu18/mc-je2be-map-converter/issues/388
[#389]: https://github.com/tapu18/mc-je2be-map-converter/issues/389
[#392]: https://github.com/tapu18/mc-je2be-map-converter/issues/392
[#421]: https://github.com/tapu18/mc-je2be-map-converter/issues/421
[#463]: https://github.com/tapu18/mc-je2be-map-converter/issues/463
[#492]: https://github.com/tapu18/mc-je2be-map-converter/issues/492
[#550]: https://github.com/tapu18/mc-je2be-map-converter/issues/550
[#552]: https://github.com/tapu18/mc-je2be-map-converter/issues/552
[#574]: https://github.com/tapu18/mc-je2be-map-converter/issues/574
[#603]: https://github.com/tapu18/mc-je2be-map-converter/issues/603
[#604]: https://github.com/tapu18/mc-je2be-map-converter/issues/604
[#607]: https://github.com/tapu18/mc-je2be-map-converter/issues/607
[#615]: https://github.com/tapu18/mc-je2be-map-converter/issues/615
[#657]: https://github.com/tapu18/mc-je2be-map-converter/issues/657
[#659]: https://github.com/tapu18/mc-je2be-map-converter/issues/659
[#668]: https://github.com/tapu18/mc-je2be-map-converter/issues/668
[#683]: https://github.com/tapu18/mc-je2be-map-converter/issues/683
[#684]: https://github.com/tapu18/mc-je2be-map-converter/issues/684
[#718]: https://github.com/tapu18/mc-je2be-map-converter/issues/718
[#758]: https://github.com/tapu18/mc-je2be-map-converter/issues/758
[#787]: https://github.com/tapu18/mc-je2be-map-converter/issues/787
[#802]: https://github.com/tapu18/mc-je2be-map-converter/issues/802
[#810]: https://github.com/tapu18/mc-je2be-map-converter/issues/810
[#824]: https://github.com/tapu18/mc-je2be-map-converter/issues/824
[#825]: https://github.com/tapu18/mc-je2be-map-converter/issues/825
[#858]: https://github.com/tapu18/mc-je2be-map-converter/issues/858
[#874]: https://github.com/tapu18/mc-je2be-map-converter/issues/874
[#876]: https://github.com/tapu18/mc-je2be-map-converter/issues/876
[#877]: https://github.com/tapu18/mc-je2be-map-converter/issues/877
[#879]: https://github.com/tapu18/mc-je2be-map-converter/issues/879
[#880]: https://github.com/tapu18/mc-je2be-map-converter/issues/880
[#884]: https://github.com/tapu18/mc-je2be-map-converter/issues/884
[#888]: https://github.com/tapu18/mc-je2be-map-converter/issues/888
[#906]: https://github.com/tapu18/mc-je2be-map-converter/issues/906
[#907]: https://github.com/tapu18/mc-je2be-map-converter/issues/907
[#908]: https://github.com/tapu18/mc-je2be-map-converter/issues/908
[#909]: https://github.com/tapu18/mc-je2be-map-converter/issues/909
[#1222]: https://github.com/tapu18/silkport/issues/1222
[#1213]: https://github.com/tapu18/silkport/issues/1213
[#915]: https://github.com/tapu18/mc-je2be-map-converter/issues/915
[#938]: https://github.com/tapu18/mc-je2be-map-converter/issues/938
[#942]: https://github.com/tapu18/mc-je2be-map-converter/issues/942
[#952]: https://github.com/tapu18/mc-je2be-map-converter/issues/952
[#1013]: https://github.com/tapu18/mc-je2be-map-converter/issues/1013
[#1014]: https://github.com/tapu18/mc-je2be-map-converter/issues/1014
[#1017]: https://github.com/tapu18/mc-je2be-map-converter/issues/1017
[#1021]: https://github.com/tapu18/mc-je2be-map-converter/issues/1021
[#1040]: https://github.com/tapu18/mc-je2be-map-converter/issues/1040
[#1060]: https://github.com/tapu18/mc-je2be-map-converter/issues/1060
[#1067]: https://github.com/tapu18/mc-je2be-map-converter/issues/1067
[#1071]: https://github.com/tapu18/mc-je2be-map-converter/issues/1071
[#1119]: https://github.com/tapu18/mc-je2be-map-converter/issues/1119
[#1120]: https://github.com/tapu18/mc-je2be-map-converter/issues/1120
[#1205]: https://github.com/tapu18/mc-je2be-map-converter/issues/1205
[#1206]: https://github.com/tapu18/mc-je2be-map-converter/issues/1206
[#1207]: https://github.com/tapu18/mc-je2be-map-converter/issues/1207
