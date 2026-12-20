# 変換レポートの警告コード

変換レポート（Markdown・JSON）に出る `code` の意味と対処。表の部分は [`npm run docs:compatibility`](README.md#再生成) が作る。

- 「対処は未定」は、変換器の対応を待つ項目。「不要」は処理の記録。
- 警告がないことは、Java と同じに動く保証ではない。警告の出ない欠落は[対応状況の概要](../feature-status.md)に「警告なし」と書く。

<!-- generated:warning-codes -->

### コマンドブロック

| コード | 意味 | 対処 |
| --- | --- | --- |
| `CMD_GRAMMAR_UNAVAILABLE` | ワールドの版のコマンド文法がなく、コマンドを書き換えていない | 詳細の案内に従って版別文法を導入し、変換し直す。対象外の版は変換できない |
| `CMD_VERSION_UPGRADE` | 旧版の書き方を新しい版の形に正確に直せない | Java 側で対象の版の書き方に直す |
| `CMD_SUMMON_NBT` | 召喚の NBT の一部のキーを再現しない | 対処は未定（変換器の対応を待つ） |
| `CMD_SUMMON_NBT_APPROXIMATED` | 召喚の NBT の一部のキー（体力など）を BE の範囲に合わせて近似する | 対処は未定（変換器の対応を待つ） |
| `CMD_DISPLAY_RUNTIME` | 表示エンティティの召喚は BE のコマンド 1 個に書き換えず、ランタイムで初期化する | チェーンの警告を確認し、チェーンをランタイムで実行できる形にする |
| `CMD_DISPLAY_TEXT_APPROXIMATED` | text_display の見た目は BE の文字表示で近似する（静的な文字・背景・奥行き・回転・均一な拡大）。不透明度・文字揃え・折り返し・四元数の回転・不均一な拡大・向き付きのビルボードは異なり、表示数の上限で描画されないことがある | 対処は未定（変換器の対応を待つ） |
| `CMD_DISPLAY_APPROXIMATED` | 表示エンティティの NBT は型を保って保持するが、補間・明るさ・影・カリング・Java の文字の配置は再現しない | 対処は未定（変換器の対応を待つ） |
| `CMD_ITEM_APPEARANCE` | アイテムは渡すが、名前・説明・ツールチップ・モデル・光沢などの見た目の一部を再現しない | JSON レポートの詳細で該当するコンポーネントを確認する |
| `CMD_ITEM_EFFECT` | アイテムは渡すが、属性・食べ物・最大数などの働きを変えるコンポーネントを再現しない。BE の元のアイテムと同じ働きをする | JSON レポートの詳細で該当するコンポーネントを確認する |
| `CMD_BOSSBAR_DISPLAY` | bossbar のボスバーは、名前と █ を並べた文字でアクションバーに表示する。値・最大値・表示の有無・対象のプレイヤーは Java と同じに扱う。位置と見た目は異なり、title … actionbar の文を出している間はボスバーを表示しない | アクションバーを常に使うマップでは、どちらかの情報をサイドバーやチャットに移す |
| `CMD_GAME_RULE` | gamerule が、BE に対応する設定のないルールを変えている。コマンドは Java と同じく成功するが、BE の動作は変わらない | 違いが困る場合は、詳細の理由を確認する |
| `CMD_SIGN_UNSUPPORTED` | 看板の配置を変換できない | 対処は未定（変換器の対応を待つ） |
| `CMD_RECIPE_UNCONVERTED` | recipe がデータパックのレシピを指しているが、その定義を BE に変換できなかった。行は失敗し、プレイヤーはこのレシピで作れない | 同じレシピの DP_RECIPE_UNSUPPORTED の理由を見て定義を直すか、Java 側で作るアイテムを別の手段（give、loot、村人の取引など）で渡す |
| `CMD_RECIPE_GIVE` | recipe give がデータパック独自のレシピを指しているが、レシピの定義を BE に移していない。行は失敗し、プレイヤーはこのレシピで作れない | Java 側で、このレシピで作るアイテムを別の手段（give、loot、村人の取引など）で渡す |
| `CMD_RECIPE_TAKE` | recipe take がデータパック独自のレシピを指しているが、レシピの定義を BE に移していない。行は失敗するが、プレイヤーがレシピを覚えていない状態は Java と同じ | 行の成否を使っていなければ不要 |
| `CMD_NOT_NATIVE` | BE のコマンド 1 個に書き換えられない | 対処は未定（変換器の対応を待つ） |
| `CMD_INVALID` | ワールドの版の Java コマンドとして読めない | Java 側でこのコマンドが動くか確かめる |
| `CMD_REWRITE_CHANGED` | BE のコマンドに書き換えたが、意味や見た目が変わり得る | 対処は未定（変換器の対応を待つ） |
| `CMD_SELECTOR_VOLUME_TOUCH` | 範囲（dx・dy・dz）の選択箱の面にちょうど接するエンティティ（壁に押し付けたプレイヤーなど）を、BE では選ぶ。幅 1 の x・z 軸と distance との併用では、箱を縮めて Java に合わせられない | 接するだけの位置で選ばれて困る場合は、Java 側で dx・dz を 1 以上にするか、境界を壁の面からずらす |
| `CMD_DISPLAY_MODEL` | 表示モデルの描画に近似または省略がある | 対処は未定（変換器の対応を待つ） |
| `CMD_WRITES_COMMAND_BLOCK` | コマンドブロックを書き換える・置く・複製するコマンドで、変換後のコマンドブロックと食い違い得る | Java 側で、コマンドブロックを書き換えずに、スコアやタグで動作を切り替える |

### コマンドブロックのチェーン

| コード | 意味 | 対処 |
| --- | --- | --- |
| `CHAIN_SHAPE` | チェーンのつながり方（分岐・合流・ループなど）に未対応のものがある | Java 側でチェーンを一本道につなぎ直せるか確かめる |
| `CHAIN_DELEGATED_RESULT` | BE に任せた命令の結果の値を後ろの命令が使う。BE では成否の数しか得られない | Java 側で、命令の結果の値ではなく成否（execute store success や条件付きブロック）を使う形にする |
| `CHAIN_RUNTIME_PACK` | ランタイムパックを作れず、チェーンをランタイムで実行できない | 対処は未定（変換器の対応を待つ） |
| `CHAIN_DIMENSION` | カスタムディメンションのチェーンはランタイムで実行できない | 対処は未定（変換器の対応を待つ） |
| `CHAIN_CONDITIONAL` | 条件付きブロックが、ランタイムで再現できない成否を参照する | 対処は未定（変換器の対応を待つ） |
| `CHAIN_FUNCTION` | 呼び出す関数を静的に判定できない | 対処は未定（変換器の対応を待つ） |
| `CHAIN_EXECUTE_TARGET` | チェーンの execute on target で、対象が interaction だと確認できない。interaction なら最後に右クリックしたプレイヤーを選ぶが、モブの攻撃対象は安定版 Script API で読めず、モブが対象なら命令は失敗する | interaction が対象なら、Java 側でセレクタに type=interaction を付ける。モブが対象なら、攻撃対象を明示的に管理する |
| `CHAIN_EXECUTE_ATTACKER` | チェーンの execute on attacker で、対象が interaction だと確認できない。interaction なら最後に左クリックしたプレイヤーを選ぶが、モブやプレイヤーを最後に攻撃した相手は安定版 Script API で読めず、それらが対象なら命令は失敗する | interaction が対象なら、Java 側でセレクタに type=interaction を付ける。それ以外が対象なら、攻撃した相手を明示的に管理する |
| `CHAIN_EXECUTE_DIMENSION` | BE にないカスタムディメンションを execute in で指定している | Java 側で、カスタムディメンションの内容と処理をオーバーワールド・ネザー・エンドのいずれかに移す |
| `CHAIN_ENTITY_NBT` | エンティティの NBT の読み書きのうち、ランタイムで未対応の形を使う | 対処は未定（変換器の対応を待つ） |
| `CHAIN_BLOCK_NBT` | ブロック NBT の読み書き・条件・格納（storage への from block を含む）のうち、ランタイムで未対応の形を使う。対応するのは容器の Items と lock、飾り壺の item（読むだけ）、LOAD ストラクチャーブロックの name だけ | 対処は未定（変換器の対応を待つ） |
| `CHAIN_RUNTIME_COMMAND_SCORE_WILDCARD` | scoreboard players で、全保持者を表す * を対象か参照元に使っている。ランタイムは * に対応していない。BE に任せるとランタイムの状態とずれるため任せない | Java 側で * の代わりに対象の保持者名かセレクタを指定する |
| `CHAIN_RUNTIME_COMMAND_SCORE_CRITERION` | scoreboard objectives add の判定基準（health や統計など）に、ランタイムが対応していないものがある。目的変数が作られないため、これを使う後の命令も失敗する。BE に任せるとランタイムの状態とずれるため任せない | Java 側で、判定基準を dummy にしてコマンドで値を更新する形にできるか確かめる |
| `CHAIN_RUNTIME_COMMAND_SCORE_OBJECTIVE_NAME` | scoreboard objectives add の表示名に、色・書式や動的な値（セレクタなど）がある。目的変数が作られないため、これを使う後の命令も失敗する。BE に任せるとランタイムの状態とずれるため任せない | Java 側で表示名を色・書式のない固定の文字にする |
| `CHAIN_RUNTIME_COMMAND_SCORE_DISPLAY` | スコアボードの表示設定（表示名の書式、数値の書式 numberformat、ハート表示、チーム色のサイドバーなど）は BE のスコアボードで再現できない。スコアの値には影響しない。BE に任せるとランタイムの状態とずれるため任せない | Java 側で、見せたい文字を tellraw や title などスコアボード以外で表示する |
| `CHAIN_RUNTIME_COMMAND_BOSSBAR_NAME` | bossbar の名前の nbt 成分が、ランタイムで読めない値を参照している。名前は変わらず、add ではボスバーが作られない。BE に任せるとランタイムの状態とずれるため任せない | Java 側で名前を固定の文字・スコア・storage の値にする |
| `CHAIN_RUNTIME_COMMAND_STORAGE` | data … storage に、ランタイムが対応していない値の取得元（from block など）か書き方がある。BE に任せるとランタイムの状態とずれるため任せない | JSON レポートで未対応の形を確認する |
| `CHAIN_RUNTIME_COMMAND_RANDOM_SEQUENCE` | random に乱数列の名前かシードを指定している。BE では Java と同じ順の値を再現できない。この命令は失敗する | Java 側で乱数列の名前・シードを外して random value <範囲> の形にする。決まった順の値が必要なら、値を storage やスコアに並べて順に読む |
| `CHAIN_RUNTIME_COMMAND_TEXT_NBT` | tellraw・title の nbt 成分が、ランタイムで読めない値（未対応のエンティティ・ブロックの NBT など）を参照している。文は表示されない。BE に任せるとランタイムの状態とずれるため任せない | JSON レポートで読めないパスを確認し、Java 側で値を storage かスコアに移してから表示する |
| `CHAIN_RUNTIME_COMMAND_DISPLAY_TEXT` | text_display の text に、BE の文字にできない成分（nbt・keybind・object などの動的なテキスト）がある。表示エンティティは召喚されない。BE に任せるとランタイムの状態とずれるため任せない | Java 側で text を固定の文字やスコアの表示だけにする |
| `CHAIN_RUNTIME_COMMAND_DISPLAY_MATRIX` | 表示エンティティの transformation が 16 個の数の行列で、回転や軸ごとに違う拡大を含む。ランタイムが読める行列は平行移動と均一な拡大だけで、表示エンティティは召喚されない。BE に任せるとランタイムの状態とずれるため任せない | Java 側で transformation を translation・left_rotation・scale・right_rotation に分けて書く |
| `CHAIN_RUNTIME_COMMAND` | ランタイムだけが扱うコマンド（スコア、storage、schedule、進捗、ディスプレイ）の未対応の形を使う。BE に任せるとランタイムの状態とずれるため任せない | 対処は未定（変換器の対応を待つ） |
| `CHAIN_GRAMMAR_UNAVAILABLE` | ワールドの版のコマンド文法がなく、チェーンを振り分けていない | 詳細の案内に従って版別文法を導入し、変換し直す。対象外の版は変換できない |
| `CMD_VERSION_UPGRADE` | 旧版の書き方を新しい版の形に正確に直せない | Java 側で対象の版の書き方に直す |
| `CHAIN_UNSUPPORTED` | チェーンの命令にランタイム・BE のどちらでも実行できないものがある | 対処は未定（変換器の対応を待つ） |
| `CHAIN_RUNTIME` | BE のコマンド 1 個にできない命令があり、チェーン全体をランタイムで実行する（BE での動作は確認していない） | 不要 |
| `CHAIN_RUNTIME_DEFERRED_SUCCESS` | BE に任せた命令の成否を後ろの命令が使うため、チェーン全体をランタイムで、その tick のコマンドブロックがすべて動いた後に実行する。成否は BE の successCount で得る。先頭の比較器は点灯せず、同じ tick の後のコマンドブロックからはこのチェーンの変化が見えない（BE での動作は確認していない） | 不要 |
| `CHAIN_RUNTIME_DEFERRED_NBT` | 看板・容器の配置、NBT の更新・文字への展開またはアイテムの操作に書き込み可能なフェーズが必要なため、チェーン全体をその tick のコマンドブロックの後に実行する。先頭の比較器は点灯せず、同じ tick の後のコマンドブロックからはこのチェーンの変化が見えない（BE での動作は確認していない） | 不要 |
| `CHAIN_RUNTIME_DEFERRED_MACRO` | 呼び出す関数のマクロ命令を実行時に BE へ委譲するため、チェーン全体をその tick のコマンドブロックの後に実行する。先頭の比較器は点灯せず、同じ tick の後のコマンドブロックからはこのチェーンの変化が見えない（BE での動作は確認していない） | 不要 |
| `CHAIN_RUNTIME_DEFERRED_BEDROCK` | 呼び出す関数が BE 側の実装（Tier3）で、書き込み可能なフェーズが必要なため、チェーン全体をその tick のコマンドブロックの後に実行する。先頭の比較器は点灯せず、同じ tick の後のコマンドブロックからはこのチェーンの変化が見えない（BE での動作は確認していない） | 不要 |
| `CHAIN_RUNTIME_DEFERRED_REWARD` | 進捗の報酬関数に BE へ委譲する命令があるため、チェーン全体をその tick のコマンドブロックの後に実行する。先頭の比較器は点灯せず、同じ tick の後のコマンドブロックからはこのチェーンの変化が見えない（BE での動作は確認していない） | 不要 |
| `CHAIN_RUNTIME_DEFERRED_SHARED` | 後に回したチェーンと同じ状態（スコア・タグ・storage・進捗・アイテム）を読み書きするため、前後関係を保つようにまとめて、その tick のコマンドブロックがすべて動いた後に実行する。先頭の比較器は点灯せず、同じ tick の後のコマンドブロックからはこのチェーンの変化が見えない（BE での動作は確認していない） | 不要 |
| `CHAIN_RUNTIME_DEFERRED` | 委譲後のワールド読み取り、またはブロック条件の同期判定に書き込み可能な段階が必要なため、チェーン全体をランタイムで、その tick のコマンドブロックがすべて動いた後に実行する。先頭の比較器は点灯せず、同じ tick の後のコマンドブロックからはこのチェーンの変化が見えない（BE での動作は確認していない） | 不要 |
| `CHAIN_SUCCESS_READ` | ランタイムに回したチェーンの成否を、比較器やチェーンの外の条件付きブロックが読む | Java 側で、成否をスコアなどに記録し、比較器や条件付きブロックの代わりにその値を読む |
| `CHAIN_SHARED_STATE` | 実行フェーズ（BE コマンド・即時ランタイム・tick の最後のランタイム）が異なるチェーンが同じ状態を読み書きし、同じ tick に動くと前後関係が変わり得る | Java 側で、同じ状態を読み書きするチェーンを 1 本にまとめる |
| `CHAIN_REPEAT_CHUNK_ORDER` | 別々のチャンクにあるリピートチェーンが同じ状態を読み書きし、同じ tick の中の実行順が定まらない | Java 側で、同じ状態を読み書きするリピートチェーンを 1 本にまとめる |
| `CHAIN_INPUT_ORDER` | 同じボタン・レバー・感圧板で同じ tick に起動するチェーンの、Java の実行順（隣接更新の順）を BE で再現できない。BE のコマンドブロックの実行順は揺れる | Java 側で、同じ入力で動くインパルスを 1 つにまとめ、チェーンで順に実行する |
| `CHAIN_BLOCK_SKIPPED` | チェーンのこのコマンドブロックはランタイム・BE のどちらでも実行できず、BE では失敗したものとして扱う。チェーンの残りのブロックは実行する | 対処は未定（変換器の対応を待つ） |

### データパック

| コード | 意味 | 対処 |
| --- | --- | --- |
| `DP_SCORE_DISPLAY` | スコアの別名は表示に反映せず、元の保持者名と数値を使う | 対処は未定（変換器の対応を待つ） |
| `DP_BOSSBAR_DISPLAY` | 関数の bossbar のボスバーは、名前と █ を並べた文字でアクションバーに表示する。値・最大値・表示の有無・対象のプレイヤーは Java と同じに扱う。位置と見た目は異なり、title … actionbar の文を出している間はボスバーを表示しない | アクションバーを常に使うマップでは、どちらかの情報をサイドバーやチャットに移す |
| `DP_GAME_RULE` | 関数の gamerule の行が、BE に対応する設定のないルールを変えている。行は Java と同じく成功するが、BE の動作は変わらない | 違いが困る場合は、JSON レポートの error で内容を確認する |
| `DP_PREDICATE_UNSUPPORTED` | predicate に評価できない条件がある | JSON レポートの理由を確認し、対応する条件へ変更する |
| `DP_LOOT_TABLE` | ルートテーブルに再現できない部分がある。未対応の修飾子は適用せずにアイテムを渡し、未対応の項目・条件・抽選回数・参照に当たった loot コマンドと LootTable の設定は失敗する | JSON レポートの error で該当する項目を確認し、Java 側で対応する修飾子（set_count・set_components・set_name・set_lore・set_custom_data）だけの定義に変える |
| `DP_LOOT_COMMAND` | 関数の loot コマンドを再現できない。この行は実行時に失敗する | Java 側で、データパックのルートテーブルを使う loot … loot <テーブル> の形に変えるか、give・item replace・summon item に置き換える |
| `DP_LOOT_OVERRIDE` | バニラのルートテーブルの置き換えは loot コマンドと、関数で容器に LootTable を設定する行からだけ使う。BE のブロックの破壊・モブ・釣り・容器の中身は変わらない | Java 側で、中身を変えたい容器には、あらかじめアイテムを入れておく |
| `DP_BUILTIN_PACK` | Java 組み込みのデータパック（実験的機能など）は同梱しない | 対処は未定（変換器の対応を待つ） |
| `DP_OVERLAY` | pack.mcmeta のオーバーレイを選べず、オーバーレイの中身を使っていない | Java 側で overlays の directory と formats を確かめる |
| `DP_FILTER` | pack.mcmeta の filter.block によるリソースの遮断を再現できない。進捗・クラフト・ドロップなどの動作が Java と異なる場合がある | 対象パターンを確認し、影響を受ける進行条件やクラフト・ドロップの制限を BE で確認し、必要に応じて調整する |
| `DP_PACK_FORMAT` | pack.mcmeta の pack_format を読み取れず、パックの関数・タグ・進捗・predicate を読んでいない | Java 側で pack.mcmeta の pack_format（または min_format・max_format）を確かめる |
| `DP_GRAMMAR_UNAVAILABLE` | パックの版に合うコマンド文法がなく、パックの関数・タグ・進捗・predicate を読んでいない | 詳細の案内に従って版別文法を導入し、変換し直す。対象外の版は変換できない |
| `DP_GRAMMAR_AMBIGUOUS` | pack_format だけでは文法の版が一つに決まらず、パックの関数・タグ・進捗・predicate を読んでいない | 対処は未定（変換器の対応を待つ） |
| `DP_ADVANCEMENT_JSON` | 進捗の定義を読み取れず同梱していない | Java 側で進捗の基準・達成条件・親・報酬関数の書式を確かめる |
| `DP_CLICK_EVENT` | クリック操作を再現できない | JSON レポートで操作と命令を確認する |
| `DP_ADVANCEMENT_TRIGGER` | 進捗の自動達成条件に未対応の項目があり、この基準は自動達成しない | JSON レポートで基準名と未対応条件を確認する |
| `DP_ADVANCEMENT_TRIGGER_APPROXIMATED` | 在庫の進捗は装備だけの変更を検知せず、装備とプレイヤー条件は後の在庫イベント処理時に取得する | 装備だけの変更や同 tick 中の位置変更に依存する場合は動作を確認する |
| `DP_ADVANCEMENT_ITEM_COMPONENTS` | 進捗のアイテム成分の条件は、ランタイムが成分を保存できたアイテムだけが満たす | JSON レポートで基準名を確認し、対象のアイテムを渡す命令の警告も確認する。変換前から置かれていたアイテムの独自データは移らない |
| `DP_TAG_JSON` | 関数タグの JSON を読み取れない | Java 側でタグの JSON の書式を直す |
| `DP_ENTITY_TYPE_TAG_JSON` | エンティティ種別タグの JSON を読み取れない | Java 側でタグの JSON の書式を直す |
| `DP_ENTITY_TYPE_TAG_UNAVAILABLE` | 変換元の Java 版のエンティティ種別タグを読み取れない | 変換元と同じ Java 版のサーバーとレポートを準備する |
| `DP_ENTITY_TYPE_TAG_UNLOADED` | エンティティ種別タグに読み込めない参照がある | Java 側でタグの必須参照と入れ子を確認する |
| `DP_TAG_ENTRY_OMITTED` | 関数タグが変換から除外した関数を含む。変換後はその関数を除いたタグの残りだけを呼ぶ | 同じパックの除外理由（関数の行の警告）を解消する |
| `DP_TAG_NOT_LOADED` | 関数タグが存在しない関数・タグを必須で参照しており、Java と同じくこのタグを読み込まない | Java 側で参照先の関数を用意するか、参照を {"id": …, "required": false} にする |
| `DP_TAG_CYCLE` | 関数タグが循環して参照しており、ランタイムを初期化できない | Java 側でタグの循環を解く |
| `DP_PARSE_FAILED` | パックの版のコマンドとして読めない行があり、この関数を同梱していない | Java 側でこの行が対象の版で動くか確かめる |
| `DP_LINE_CONTINUATION_EOF` | 最終行が行末の \ で終わり、Java でもこの関数は読み込まれない | Java 側で最終行の行末の \ を消す |
| `DP_MACRO_PLACEHOLDER` | マクロ行の $(…) の書き方が正しくない | Java 側で $(名前) の書き方を直す |
| `DP_MACRO_SHAPE` | マクロの値によってコマンドの形が変わり得るため、事前に変換できない | Java 側でマクロの値がコマンド名やサブコマンドを変えないようにする |
| `DP_MACRO_BOUNDARY` | マクロの値が引数の区切りをまたぐため、事前に変換できない | Java 側でマクロの値を引数 1 個の中に収める |
| `DP_SUMMON_NBT` | 召喚の NBT の一部のキーを再現しない | 対処は未定（変換器の対応を待つ） |
| `DP_SIGN_APPROXIMATED` | 看板の文の一部を近似または省略した | 対処は未定（変換器の対応を待つ） |
| `DP_CONTAINER_APPROXIMATED` | 容器の中身の一部を近似または省略した | JSON レポートの error で該当する項目を確認する |
| `DP_ENTITY_NBT_SELECTOR` | 関数の行に未対応のエンティティ NBT セレクタがある。この行は実行時に失敗する | 対処は未定（変換器の対応を待つ） |
| `DP_SELECTOR_ARGUMENT` | 関数の行の execute に、ランタイムが対応していないセレクタ引数がある。関数は同梱したが、この行は実行時に失敗する | JSON レポートの error で該当する引数名を確認し、Java 側で別の引数に書き換える |
| `DP_BLOCK_TAG` | 関数の行の execute if\|unless block が、ランタイムが対応していないブロックタグ（#…）を指定している。関数は同梱したが、この行は実行時に失敗する | JSON レポートの error で該当するタグを確認し、Java 側でタグの代わりに個々のブロックを調べる条件に書き換える |
| `DP_EXECUTE_STEP` | 関数の行に、ランタイムが対応していない execute のサブコマンドがある。関数は同梱したが、この行は実行時に失敗する | JSON レポートの error で該当するサブコマンドを確認する |
| `DP_ENTITY_NBT` | 関数の行に、ランタイムが対応していないエンティティ NBT の条件・格納・操作がある。関数は同梱したが、この行は実行時に失敗する | JSON レポートの error で該当する NBT パスを確認する |
| `DP_BLOCK_NBT` | 関数の行に、ランタイムが対応していないブロック NBT の読み書き・条件・格納がある。対応するのは容器の Items と lock、飾り壺の item（読むだけ）、LOAD ストラクチャーブロックの name、データパックのルートテーブルを LootTable に設定する行だけ。関数は同梱したが、この行は実行時に失敗する | JSON レポートの error で該当する NBT パス・アイテム・コンポーネントを確認する |
| `DP_RUNTIME_COMMAND_SCORE_WILDCARD` | scoreboard players で、全保持者を表す * を対象か参照元に使っている。ランタイムは * に対応していない。関数は同梱したが、この行は実行時に失敗する | Java 側で * の代わりに対象の保持者名かセレクタを指定する |
| `DP_RUNTIME_COMMAND_SCORE_CRITERION` | scoreboard objectives add の判定基準（health や統計など）に、ランタイムが対応していないものがある。目的変数が作られないため、これを使う後の命令も失敗する。関数は同梱したが、この行は実行時に失敗する | Java 側で、判定基準を dummy にしてコマンドで値を更新する形にできるか確かめる |
| `DP_RUNTIME_COMMAND_SCORE_OBJECTIVE_NAME` | scoreboard objectives add の表示名に、色・書式や動的な値（セレクタなど）がある。目的変数が作られないため、これを使う後の命令も失敗する。関数は同梱したが、この行は実行時に失敗する | Java 側で表示名を色・書式のない固定の文字にする |
| `DP_RUNTIME_COMMAND_SCORE_DISPLAY` | スコアボードの表示設定（表示名の書式、数値の書式 numberformat、ハート表示、チーム色のサイドバーなど）は BE のスコアボードで再現できない。スコアの値には影響しない。関数は同梱したが、この行は実行時に失敗する | Java 側で、見せたい文字を tellraw や title などスコアボード以外で表示する |
| `DP_RUNTIME_COMMAND_BOSSBAR_NAME` | bossbar の名前の nbt 成分が、ランタイムで読めない値を参照している。名前は変わらず、add ではボスバーが作られない。関数は同梱したが、この行は実行時に失敗する | Java 側で名前を固定の文字・スコア・storage の値にする |
| `DP_RUNTIME_COMMAND_STORAGE` | data … storage に、ランタイムが対応していない値の取得元（from block など）か書き方がある。関数は同梱したが、この行は実行時に失敗する | JSON レポートで未対応の形を確認する |
| `DP_RUNTIME_COMMAND_RANDOM_SEQUENCE` | random に乱数列の名前かシードを指定している。BE では Java と同じ順の値を再現できない。関数は同梱したが、この行は実行時に失敗する | Java 側で乱数列の名前・シードを外して random value <範囲> の形にする。決まった順の値が必要なら、値を storage やスコアに並べて順に読む |
| `DP_RUNTIME_COMMAND_TEXT_NBT` | tellraw・title の nbt 成分が、ランタイムで読めない値（未対応のエンティティ・ブロックの NBT など）を参照している。文は表示されない。関数は同梱したが、この行は実行時に失敗する | JSON レポートで読めないパスを確認し、Java 側で値を storage かスコアに移してから表示する |
| `DP_RUNTIME_COMMAND_DISPLAY_TEXT` | text_display の text に、BE の文字にできない成分（nbt・keybind・object などの動的なテキスト）がある。表示エンティティは召喚されない。関数は同梱したが、この行は実行時に失敗する | Java 側で text を固定の文字やスコアの表示だけにする |
| `DP_RUNTIME_COMMAND_DISPLAY_MATRIX` | 表示エンティティの transformation が 16 個の数の行列で、回転や軸ごとに違う拡大を含む。ランタイムが読める行列は平行移動と均一な拡大だけで、表示エンティティは召喚されない。関数は同梱したが、この行は実行時に失敗する | Java 側で transformation を translation・left_rotation・scale・right_rotation に分けて書く |
| `DP_RUNTIME_COMMAND` | 関数の行に、ランタイムだけが扱うコマンド（スコア、storage、schedule、進捗、ディスプレイ）の未対応の形がある。BE に任せるとランタイムの状態とずれるため任せない。関数は同梱したが、この行は実行時に失敗する | JSON レポートの error で未対応の形を確認する |
| `DP_ITEM_COMMAND` | 関数のアイテム操作を再現できない | JSON レポートで対象スロットやコンポーネントを確認する |
| `DP_ITEM_APPEARANCE` | アイテムは渡すが、名前・説明・ツールチップ・モデル・光沢などの見た目の一部を再現しない | JSON レポートの詳細で該当するコンポーネントを確認する |
| `DP_ITEM_EFFECT` | アイテムは渡すが、属性・食べ物・最大数などの働きを変えるコンポーネントを再現しない。BE の元のアイテムと同じ働きをする | JSON レポートの詳細で該当するコンポーネントを確認する |
| `DP_CUSTOM_DIMENSION` | 関数の行が、BE にないカスタムディメンションを execute in で指定している。関数は同梱したが、この行は実行時に失敗する | Java 側で、カスタムディメンションの内容と処理をオーバーワールド・ネザー・エンドのいずれかに移す |
| `DP_CUSTOM_DIMENSION_CONDITION` | 関数の行が、BE にないカスタムディメンションにいるかを調べている。BE では if dimension は常に不成立、unless dimension は常に成立になる | Java 側で、カスタムディメンションの内容と処理をオーバーワールド・ネザー・エンドのいずれかに移す |
| `DP_EXECUTE_TARGET` | 関数の行の execute on target で、対象が interaction だと確認できない。interaction なら最後に右クリックしたプレイヤーを選ぶが、モブの攻撃対象は安定版 Script API で読めず、モブが対象なら命令は失敗する | interaction が対象なら、Java 側でセレクタに type=interaction を付ける。モブが対象なら、攻撃対象を明示的に管理する |
| `DP_EXECUTE_ATTACKER` | 関数の行の execute on attacker で、対象が interaction だと確認できない。interaction なら最後に左クリックしたプレイヤーを選ぶが、モブやプレイヤーを最後に攻撃した相手は安定版 Script API で読めず、それらが対象なら命令は失敗する | interaction が対象なら、Java 側でセレクタに type=interaction を付ける。それ以外が対象なら、攻撃した相手を明示的に管理する |
| `DP_ITEM_CONDITION` | 関数のアイテム条件を再現できない | JSON レポートで未対応のアイテム条件を確認する |
| `DP_RECIPE_UNSUPPORTED` | データパックのレシピを BE に変換できない。BE ではこのレシピで作れない（素のアイテムへの置き換えもしない） | JSON レポートの理由を見て、Java 側で材料や結果を対応範囲の形にするか、作るアイテムを別の手段（give、loot、村人の取引など）で渡す |
| `DP_RECIPE_OVERLAP_UNCHECKED` | レシピは変換したが、同じ材料のバニラのレシピがあるかを確認していない。重なると別の結果になり得る | npm run setup:converter を実行してから変換し直す |
| `DP_RECIPE_REWARD` | 進捗の報酬によるレシピの解放は、BE では行わない。未解放のレシピを作れない設定（limited_crafting）のマップでは作れないままになる | Java 側で、進捗の報酬の関数から recipe give を実行する |
| `DP_RECIPE_UNCONVERTED` | recipe がデータパックのレシピを指しているが、その定義を BE に変換できなかった。行は失敗し、プレイヤーはこのレシピで作れない | 同じレシピの DP_RECIPE_UNSUPPORTED の理由を見て定義を直すか、Java 側で作るアイテムを別の手段（give、loot、村人の取引など）で渡す |
| `DP_RECIPE_GIVE` | recipe give がデータパック独自のレシピを指しているが、レシピの定義を BE に移していない。行は失敗し、プレイヤーはこのレシピで作れない | Java 側で、このレシピで作るアイテムを別の手段（give、loot、村人の取引など）で渡す |
| `DP_RECIPE_TAKE` | recipe take がデータパック独自のレシピを指しているが、レシピの定義を BE に移していない。行は失敗するが、プレイヤーがレシピを覚えていない状態は Java と同じ | 行の成否を使っていなければ不要 |
| `DP_NATIVE_UNSUPPORTED` | 関数の行を BE のコマンドに書き換えられない。関数は同梱したが、この行は実行時に失敗する | 対処は未定（変換器の対応を待つ） |
| `DP_REWRITE_CHANGED` | 関数の行を BE のコマンドに書き換えたが、意味や見た目が変わり得る | 対処は未定（変換器の対応を待つ） |
| `DP_NATIVE_VERSION_CONFLICT` | 同じ関数の行が、パックの版ごとに違う BE のコマンドになるため委譲しない。関数は同梱したが、この行は実行時に失敗する | 対処は未定（変換器の対応を待つ） |
| `DP_MACRO_ARGUMENT_TYPE` | マクロの値が入る引数の型が、ID の対応表での変換を必要とするか未対応 | 対処は未定（変換器の対応を待つ） |
| `CMD_VERSION_UPGRADE` | 旧版の書き方を新しい版の形に正確に直せない | Java 側で対象の版の書き方に直す |
| `DP_UNSUPPORTED` | 関数の行を変換できず、この関数を同梱していない | 対処は未定（変換器の対応を待つ） |
| `DP_FUNCTION_DIRECTORY` | パックの版では読まれないディレクトリ名（&lt;ディレクトリ>）の関数・タグは同梱していない | Java 側で、パックの版に合うディレクトリ名（1.21 以降は function、それより前は functions）か確かめる |
| `DP_OMITTED` | &lt;ディレクトリ> は移植の対象外で、BE ワールドに入れていない | 対処は未定（変換器の対応を待つ） |
| `CMD_DISPLAY_MODEL` | 表示モデルの描画に近似または省略がある | 対処は未定（変換器の対応を待つ） |
| `DP_SELECTOR_VOLUME_TOUCH` | 範囲（dx・dy・dz）の選択箱の面にちょうど接するエンティティ（壁に押し付けたプレイヤーなど）を、BE では選ぶ。幅 1 の x・z 軸と distance との併用では、箱を縮めて Java に合わせられない | 接するだけの位置で選ばれて困る場合は、Java 側で dx・dz を 1 以上にするか、境界を壁の面からずらす |

### エンティティ

| コード | 意味 | 対処 |
| --- | --- | --- |
| `ENTITY_PASSENGER` | 乗り物に乗ったエンティティは再配置しない | 対処は未定（変換器の対応を待つ） |
| `ENTITY_DIMENSION` | カスタムディメンションのエンティティは再配置しない | 対処は未定（変換器の対応を待つ） |
| `ENTITY_DISPLAY_UNREADABLE` | 表示エンティティの保存値を読み取れない、または大きすぎるため再配置しない | 対処は未定（変換器の対応を待つ） |
| `ENTITY_DISPLAY_APPEARANCE` | 表示エンティティは位置・タグ・NBT を保持し、対応する見た目を近似する | 対処は未定（変換器の対応を待つ） |
| `ENTITY_DISPLAY_FIELD` | 表示エンティティのこの保存値は再現しない | 対処は未定（変換器の対応を待つ） |
| `ENTITY_DISPLAY_ITEM` | 表示エンティティの旧形式のアイテムを components に変換しない | 対処は未定（変換器の対応を待つ） |
| `ENTITY_JAVA_ONLY` | Java 専用のエンティティで、BE に同じものがない | 対処は未定（変換器の対応を待つ） |
| `ENTITY_UNSUMMONABLE` | BE では召喚できない種類で、再配置しない | 対処は未定（変換器の対応を待つ） |
| `ENTITY_NO_BEDROCK_TYPE` | BE に対応する種類がなく、再配置しない | 対処は未定（変換器の対応を待つ） |
| `ENTITY_SPECIAL_TYPE` | この種類は専用の再配置が必要で、まだ再配置しない | 対処は未定（変換器の対応を待つ） |
| `ENTITY_CHUNKER_FRAME_FIELD` | Chunker は額縁を BE のブロックへ変換し、この保存値は引き継がない | 対処は未定（変換器の対応を待つ） |
| `ENTITY_CHUNKER_TAGS` | 保存された額縁・絵画のタグは BE に移らず、tag= で選ぶコマンドの対象にならない | 対処は未定（変換器の対応を待つ） |
| `ENTITY_CHUNKER_PAINTING_NAME` | 保存された絵画の名前（CustomName）は BE に移らない | 対処は未定（変換器の対応を待つ） |
| `ENTITY_NO_POSITION` | 保存データから位置を読み取れない | 対処は未定（変換器の対応を待つ） |
| `ENTITY_DUPLICATE_UUID` | 同じ UUID のエンティティが複数保存されている | Java 側で重複したエンティティを 1 体にする |
| `ENTITY_NAME` | 名前（CustomName）の一部を再現できない | 対処は未定（変換器の対応を待つ） |
| `ENTITY_TAG` | 空または 256 文字以上のタグを省いた | 対処は未定（変換器の対応を待つ） |
| `ENTITY_INVISIBLE` | この種類の透明化（Invisible）は再現しない | 対処は未定（変換器の対応を待つ） |
| `ENTITY_VILLAGER` | 村人の職業・レベル・服装の一部を再現しない | 対処は未定（変換器の対応を待つ） |
| `ENTITY_EQUIPMENT` | 装備の一部（スロット、アイテム ID、データ値、追加データ）を再現しない | 対処は未定（変換器の対応を待つ） |
| `ENTITY_HEALTH_APPROXIMATED` | 満タンでない体力（Health）を BE の体力の範囲に収めて設定した。最大体力が Java と違う種類では割合が変わり、体力を持たない種類には設定しない | 対処は未定（変換器の対応を待つ） |
| `ENTITY_HEALTH_INVALID` | 体力（Health）が 0 以下か数でなく、BE では初期化できない | 対処は未定（変換器の対応を待つ） |
| `ENTITY_ARMOR_STAND_ONLY` | 透明化（Invisible）・重力の無効化（NoGravity）は防具立てでだけ再現し、ほかの種類では再現しない | 対処は未定（変換器の対応を待つ） |
| `ENTITY_STATE_INVALID` | 真偽値のキーの値が整数でなく、再現しない | Java 側で値を 0b または 1b にする |
| `ENTITY_STATE_UNSUPPORTED` | BE で設定する汎用の方法がない初期状態（Invulnerable・DeathLootTable・Marker・Silent・NoAI・active_effects・Small・ShowArms・NoBasePlate・CustomNameVisible・Pose）は再現しない | 対処は未定（変換器の対応を待つ） |
| `ENTITY_SCALE` | 保存された大きさ（scale 属性）を引き継がず、BE の標準の大きさで再配置する | 対処は未定（変換器の対応を待つ） |
| `ENTITY_LOOT_TABLE` | チェスト付きトロッコなどの中身のルートテーブル（LootTable）を引き継がず、開けたときに入るはずの中身は入らない | 対処は未定（変換器の対応を待つ） |
| `ENTITY_CUSHION` | クッションの色（color）・設置座標（block_pos）を引き継がない | 対処は未定（変換器の対応を待つ） |
| `ENTITY_BOAT_TYPE` | ボートの木材の種類（Type）を引き継がず、BE の既定のボートで再配置する | 対処は未定（変換器の対応を待つ） |
| `ENTITY_FIELD_NOT_RESTORED` | この保存値は再現しない | 対処は未定（変換器の対応を待つ） |
| `ENTITY_FIELD` | エンティティの属性の一部を再現しない | 対処は未定（変換器の対応を待つ） |

### スコア

| コード | 意味 | 対処 |
| --- | --- | --- |
| `SCORE_DISPLAY` | 保存されたスコア表示の一部を再現しない | 対処は未定（変換器の対応を待つ） |
| `SCORE_ENTITY_CHUNKER` | 保存された額縁・絵画が持つスコアは、地形変換器が変換した BE の額縁・絵画に結び付けられず、移さない | 対処は未定（変換器の対応を待つ） |
| `SCORE_ENTITY_MISSING` | スコアを持つエンティティを再配置しないため、このスコアは移さない | 対処は未定（変換器の対応を待つ） |
| `SCORE_CRITERION_UNSUPPORTED` | scoreboard.dat に保存された目的変数の判定基準（health や統計など）に、ランタイムが対応していない。目的変数と保存された値は移すが dummy と同じ扱いになり、ゲーム中の出来事では値が変わらない | Java 側で、判定基準を dummy にしてコマンドで値を更新する形にできるか確かめる |
| `SCORE_RENDER_TYPE_UNSUPPORTED` | scoreboard.dat に保存された目的変数の描画の種類（ハート表示）は BE のスコアボードで再現できず、数値で表示する。スコアの値には影響しない | 数値の表示で困る場合は、Java 側で、見せたい文字を tellraw や title などスコアボード以外で表示する |
| `SCORE_TRIGGER_INPUT` | BE には Java の /trigger がないため、プレイヤーはチャットで /je2be:trigger &lt;目的変数> [add\|set &lt;値>] と入力する。有効化と 1 回の消費は Java と同じ | マップ内の案内（看板・本・tellraw など）が /trigger を示す場合は、配布ページなどで BE では /je2be:trigger と入力するよう案内する |
| `SCORE_TEAM_UNSUPPORTED` | scoreboard.dat に保存されたチームは BE ワールドに移していない。メンバーの所属と、味方への攻撃・色・名札・衝突・接頭辞などの設定は失われる | 対処は未定（変換器の対応を待つ） |

### storage

| コード | 意味 | 対処 |
| --- | --- | --- |
| `STORAGE_UNREADABLE` | storage を読み取れない、または初期化パックに入れられない | 対処は未定（変換器の対応を待つ） |

### 看板

| コード | 意味 | 対処 |
| --- | --- | --- |
| `SIGN_CLICK_DISABLED` | Java でも実行されない看板のクリック命令は登録していない | 不要 |
| `SIGN_CLICK_PERMISSION` | Java でも権限不足で失敗する看板のクリック命令は登録していない | 不要 |
| `SIGN_CLICK_ACTION` | コマンド実行以外の看板のクリック操作は BE で再現しない | 対処は未定（変換器の対応を待つ） |
| `SIGN_CLICK_GRAMMAR` | ワールドの版のコマンド文法がなく、看板のクリック命令を変換していない | 対処は未定（変換器の対応を待つ） |
| `SIGN_CLICK_FACING` | 看板の向きまたは BE のブロックを特定できず、クリック命令を登録していない | 対処は未定（変換器の対応を待つ） |
| `SIGN_CLICK_COMMAND` | 看板のクリック命令の一部を BE で実行できない | 対処は未定（変換器の対応を待つ） |

### 置かれたアイテム

| コード | 意味 | 対処 |
| --- | --- | --- |
| `ITEM_CONTAINER_EMPTIED` | このアイテムの can_break・can_place_on の書き方を地形変換器が読めず、同じ容器の中身がすべて失われる（1.21.4 以前は 1 つの条件に複数のブロック、1.21.5 以降は複数の条件） | Java 側で、1.21.4 以前なら条件を 1 ブロックずつに分け、1.21.5 以降なら条件を 1 つにまとめて blocks に並べる（1.21.5 以降は、容器の中身は残るが破壊・設置の許可は失われる） |
| `ITEM_FRAME_LOST` | 額縁の中のアイテムの can_break・can_place_on の書き方を地形変換器が読めず、額縁ごと失われる（1.21.4 以前は 1 つの条件に複数のブロック、1.21.5 以降は複数の条件） | Java 側で、1.21.4 以前なら条件を 1 ブロックずつに分け、1.21.5 以降なら条件を 1 つにまとめて blocks に並べる。飾るだけのアイテムなら、この成分を外す |
| `ITEM_CUSTOM_DATA_LOST` | 置かれたアイテムの独自データ（custom_data・custom_model_data・旧 tag の独自キー）は BE に移らず、このデータを調べるコマンドの条件に一致しない | 対処は未定（変換器の対応を待つ） |
| `ITEM_BOOK_CLICK_LOST` | 置かれた本の文のクリック操作は BE で動かない（文は残る） | Java 側で、本のクリックの代わりに、ボタンやコマンドを実行する看板を使う |
| `ITEM_ADVENTURE_LOST` | 置かれたアイテムの can_break・can_place_on の全部または一部が失われ、アドベンチャーモードで Java と同じブロックを壊す・置くことができない | 対処は未定（変換器の対応を待つ） |
| `ITEM_TEXT_CHANGED` | 置かれたアイテムの名前・説明・本の文のうち、固定の文字と 16 色・太字などの書式以外は移らない（翻訳はキーがそのまま表示され、キー割り当て・スコア・セレクタ・NBT は空になる） | 対処は未定（変換器の対応を待つ） |
| `ITEM_DATA_LOST` | 置かれたアイテムのこのデータは BE に移らない | 対処は未定（変換器の対応を待つ） |
| `ITEM_DATA_UNVERIFIED` | 置かれたアイテムのこのデータが BE に移るかは確認していない | 対処は未定（変換器の対応を待つ） |
| `ITEM_CONTAINER_LOCK_UNSUPPORTED` | 容器の鍵（lock）の条件を BE で調べられない。容器は鍵なしで置かれ、誰でも開けられる | Java 側で、鍵の条件をアイテムの ID（items）・名前（custom_name）・custom_data のどれかにする |
| `ITEM_LECTERN_PAGE` | 書見台の開いたページは、そのページを含む見開きとして移る。BE は見開き単位でページを持つため、比較器の出力が Java と異なることがある | 比較器でページを読む仕掛けがあれば、BE での出力に合わせて赤石の回路を直す |
| `ITEM_CONTAINER_LOOT_TABLE` | 容器の中身を決めるルートテーブル（LootTable）を BE に移せない。開けても壊しても中身が出ない | Java 側で容器を一度開けて中身を確定させるか、アイテムを直接入れる |

### 初期ゲームルール

| コード | 意味 | 対処 |
| --- | --- | --- |
| `GAME_RULE_UNSUPPORTED` | BE に対応するゲームルールがなく、Java の既定値から変えた設定を移していない | 対処は未定（変換器の対応を待つ） |
| `GAME_RULE_UNKNOWN` | 知らないゲームルールで、BE での対応と Java の既定値を確認できていない | 対処は未定（変換器の対応を待つ） |
| `GAME_RULE_INVALID_VALUE` | 保存値をこのゲームルールの値として読み取れない | 対処は未定（変換器の対応を待つ） |
| `GAME_RULE_OUT_OF_RANGE` | 保存値が BE で設定できる範囲の外にある | 対処は未定（変換器の対応を待つ） |

### 初期ワールド設定

| コード | 意味 | 対処 |
| --- | --- | --- |
| `WORLD_DIFFICULTY_LOCK_UNSUPPORTED` | Java の難易度ロックを BE で再現できないため、変換後は難易度を変更できる | 対処は未定（変換器の対応を待つ） |
| `WORLD_BORDER_UNSUPPORTED` | Java のワールドボーダーを BE で再現できないため、行動範囲の制限と、境界の外で受けるダメージがなくなる | プレイヤーが範囲の外に出ると困る場合は、Java 側で、境界の位置をバリアブロックなどの壁で囲む |

### 保存済み forceload

| コード | 意味 | 対処 |
| --- | --- | --- |
| `FORCELOAD_CUSTOM_DIMENSION` | カスタムディメンションのため常時読み込みを復元できない | 対処は未定（変換器の対応を待つ） |
| `FORCELOAD_CAPACITY` | BE の領域上限（10 領域、1 領域 99 チャンク、合計 300 チャンク）の範囲内にまとめられず、常時読み込みを復元できない | 対処は未定（変換器の対応を待つ） |
| `FORCELOAD_UNREADABLE` | 保存済み forceload を読み取れない | 対処は未定（変換器の対応を待つ） |

### ディメンション

| コード | 意味 | 対処 |
| --- | --- | --- |
| `WORLD_CUSTOM_DIMENSION` | BE にないカスタムディメンションのため、地形・ブロック・エンティティを BE ワールドに移していない | Java 側で、カスタムディメンションの内容と処理をオーバーワールド・ネザー・エンドのいずれかに移す |

### ワールド同梱ファイル

| コード | 意味 | 対処 |
| --- | --- | --- |
| `LOAD_TEMPLATE_UNAVAILABLE` | LOAD ストラクチャーブロックで読み込める構造物のうち、変換後のワールドにないものがある。この ID を読み込んでも何も置かれない | 詳細の理由を確認し、構造物を保存し直すか、仕掛けが使う ID を変換できた構造物に変える。使っていない構造物なら対処は不要 |
| `LOAD_BLOCK_UNSUPPORTED` | LOAD ストラクチャーブロックの設定をランタイムで再現できない。BE のストラクチャーブロックのまま残し、名前の読み書きと同じ tick 内の赤石の入り切りには反応しない | Java 側で整合性（integrity）を 1.0 にする |
| `LOAD_TRIGGER_UNSUPPORTED` | LOAD ストラクチャーブロックを赤石で起動し得るコマンドブロックを、ランタイムで実行できない。同じ tick に赤石を消すと構造物が読み込まれず、消さない場合も数 tick 遅れる | JSON レポートの reason を確認し、赤石を置く命令と消す命令をデータパックの関数に移す |
| `WORLD_RESOURCE_PACK` | ワールドに同梱された Java のリソースパックは BE ワールドに入れていない。独自のテクスチャ・モデル・フォント・音などは BE では表示・再生されない | 対処は未定（変換器の対応を待つ） |
| `WORLD_GENERATED_STRUCTURES` | ワールドの generated/ に保存された構造物ファイルは BE ワールドに入れていない。この場所のファイルを読み込む仕掛けは、BE では構造物を置けない | 仕掛けで使う構造物は、Java 側であらかじめワールドに設置しておき、読み込みの代わりに clone で複製する。使っていないファイルなら対処は不要 |
| `WORLD_STRUCTURE_COLLISION` | 構造物の ID または出力先が重複している。採用したファイルは詳細に記載する | 両方を使う場合は一方の ID を変更し、そのファイルを読む仕掛けの参照先も変更する |
| `WORLD_STRUCTURE_PARTIAL` | 構造物に未変換の要素がある。変換できたブロック状態を同梱した | 対処は未定（変換器の対応を待つ） |
| `WORLD_STRUCTURE_SKIPPED` | 構造物を変換できなかった。詳細に記載したファイルと理由を確認する | 対処は未定（変換器の対応を待つ） |

### Tier3 の書き直し

| コード | 意味 | 対処 |
| --- | --- | --- |
| `TIER3_REWRITE_REJECTED` | Tier3 の書き直しを取り込めなかった | 採用結果にある理由を確認し、必要なら元のワールドから書き直しを検証し直す |
| `TIER3_BEDROCK_IMPLEMENTATION` | 関数の中身を BE 側の実装（Tier3）に置き換えた。変換器は実装が読み書きする状態を検査しないため、同じ状態に触れるほかのチェーンとの前後関係は警告に出ない | 検証記録のシナリオが、同じスコア・storage・ブロックに触れる仕掛けを含むかを確認する |

<!-- /generated -->
