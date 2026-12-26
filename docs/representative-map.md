# 段階1の代表マップ（#402）

自作の9区画を順に進む、1〜3時間を目安にした探索・謎解きマップ。段階1の目標は、約1,000コマンドの Java ワールドを変換し、Bedrock で人手による修正なしに最後まで遊べること。プレイ時間は設計目標で、実クライアントでの通しプレイ（#421）で確認する。

2026-12-12 の所有者の判断（#423）により、区画8「データと容器」と区画9「報酬と規則」を #899 で追加した。代表マップの一致は段階1の締めの物差しの一つで、これだけでは締めにならない（[設計 7章](design.md#7-進め方)）。

## 進行と行数

入口から扉・橋・回路を解き、目印をたどって装備を受け取り、進捗を達成して出口を選ぶ。区画ごとに開始操作と出口を設ける。区画内の複数の小部屋で、対象ブロック・座標系・条件や入力の組み合わせを変える。初期化、失敗からの復帰、再入場、演出も行数に含める。

関数の実行行と非空のコマンドブロックを、保存される定義1件につき1行と数える。呼び出し回数、繰り返し実行、プレイヤー入力、進捗や関数タグの JSON は行数の外。コマンドの型は `execute … run` の先で分類する。各行は置かれる区画に一度だけ計上する。

| 順 | 区画 | コマンドブロック | 関数 | 計 | 主な型と配分の目安 |
| ---: | --- | ---: | ---: | ---: | --- |
| 1 | ブロックの仕掛け（#404・#494・#495） | 67 | 284 | 351 | `setblock` 214（うち看板・書見台の NBT 付き12）、`fill` 85、`clone` 38、`function` 14 |
| 2 | 進行管理（#405） | 14 | 210 | 224 | `function`、`scoreboard`、`data`、`schedule`、`return` |
| 3 | コマンドブロックの回路（#406） | 73 | 28 | 101 | `function` 31、`scoreboard` 25、`setblock` 19、`kill` 13、`run` のない `execute` 12 |
| 4 | エンティティ（#407） | 19 | 101 | 120 | `summon`、`tp`、`tag`、`data`、`kill` |
| 5 | プレイヤーへの作用（#408） | 19 | 84 | 103 | `tellraw` 29、`title` 13、`give` 11、`item` 12、`clear` 8、`effect` 12、`spawnpoint` 7、`gamemode` 5、`scoreboard` 6 |
| 6 | 進捗（#409・#806） | 3 | 47 | 50 | `advancement` 10、`function` 12、`scoreboard` 12、`give` 5、`clear` 3、`run` のない `execute` 7 |
| 7 | クリックUI（#410） | 1 | 15 | 16 | `tellraw`、`scoreboard`、`function` |
| 8 | データと容器（#899） | 1 | 21 | 22 | `data modify block`、`if data block`、`data merge/remove entity`、`nbt=`、`give`、`item replace` |
| 9 | 報酬と規則（#899） | 3 | 16 | 19 | `loot give/insert`、進捗の報酬関数、`gamerule` |
| | 合計 | **200** | **806** | **1,006** | |

中規模11本で音・粒子を除くと、コマンドブロックは1,905 / 10,042行（19.0%）。代表マップは約20%で、様々な起動方法を扱う回路区画に多めに配分する。集計では最もコマンドブロックの多い1本がその68.0%を占めるため、19%はこの標本の行数で重み付けした値。各作品で同じ比率を想定する値ではない。ブロック操作は3,784 / 10,042行（37.7%）で、代表マップでも区画1と3の主な型になる。進捗やクリックUIには、出現行数が少なくても進行を止めうる型を含める。音・粒子は段階2。

## ギミックと観測

開始時の共通の段階スコアは0。各区画の終了時に1進み、次の入口が開く。区画7の出口で段階7になり、北の通路から区画8に入る。区画9の出口通過で段階9と最後の金ブロックを観測する。開始時・誤入力時・成功時を比べ、成功後の入力の連打で段階や報酬が二重に進まないことも観測する。下記の値は生成時に固定する仕様で、Java の記録と BDS の観測で照合する。観測位置と入力手順は #403 の仕組みを使い、各区画で記録する。

| 区画 | ギミック・型 | `required` | 成功条件 |
| --- | --- | --- | --- |
| 1 | ボタン・レバー・感圧板から、状態付き `setblock`、置換条件付き `fill`、`clone` を起動。絶対・相対座標を使い、`execute if block` と `if blocks` で扉・橋・隠し通路を照合 | true | 誤ったレバー状態で出口の障害物が残る。正しい入力で扉のブロックが開き、橋の全ブロックと通路に複製したパターンが指定位置・状態と一致する |
| 1 | 合図の後で文字入りの看板と本入りの書見台を `setblock … {NBT}` で置く。看板はレバーの順、本は対応する番号の組を伝える | true | 起動前は両方の位置が空で、起動後に所定の看板の行と書見台の本のページが読める。その手順でのみ隠し通路が開く。ブロック状態と読める内容の両方を確かめる |
| 2 | `load`・`tick`、段階フラグ、`execute store result` の score/storage 双方向転送、`function … with storage` と `return` | true | 初期化後のカウンタが0、正解の入力値3が storage 経由でスコアに戻り、マクロで指定された位置に目印が1個置かれる。誤入力の戻り値0では進まない |
| 2 | `schedule function` の遅延と予約の取消、再読込からの進行復帰 | true | 予約期限の直前は扉が閉じ、期限後の観測窓で1回だけ開く。取消後は期限を過ぎても閉じたまま。保存・再読込後に獲得済みのフラグと storage の値3が残る |
| 3 | レッドストーンのインパルス、条件付き・無条件のチェーン、常時実行・要動力のリピート、成否を見る比較器。同期評価できない委譲と後続条件を同じチェーンで使う | true | 対象ありでは `kill` の後の条件付きスコアが1、対象なしでは0、無条件の記録は両方で1。リピートの停止後はカウンタが増えない。比較器は BE に残る独立したネイティブ回路に置き、正解側だけ出力ありを観測する |
| 4 | NBT 付き `summon`、`tag`、`tp`、`kill`。目印の `marker` と非プレイヤーの対象を動かし、`data modify entity` の `Pos`・`NoGravity` と `data get entity` の装備を照合 | true | 指定した対象だけが移動し、座標とタグ、`NoGravity`、装備スロットのアイテムIDが記録と一致する。片付け後は対象0体、対照1体 |
| 4 | 落とした鍵の `Item.id`・`Item.count` を `nbt=` で判定。否定セレクタも使う | true | 指定場所の同種・正しい個数の1スタックでのみ出口が開き、鍵エンティティが消える。同種の個数違いと別アイテムは、別々の初期状態から試し、各回でアイテムが残り出口も閉じる |
| 4 | `text_display` の目印表示 | false | 表示を見たときに事前に決めた目印を識別できる。進む先は通路のブロックでも分かる |
| 5 | `give`・`item replace`・`clear` による受け渡し、`effect give/clear`、`gamemode`、`spawnpoint` | true | 入場で対象スロットに指定の名前・説明を持つ装備が1個入り、使用後に所定の鍵だけ消える。指定エフェクトの種類・強度と解除後の消失、モードと復帰座標を観測する |
| 5 | `title`・`tellraw`・サイドバーの説明表示 | false | 適切なタイミングでプレイヤーに見出しと現在のスコアが見える。状態の変化は区画のブロックでも観測できる |
| 6 | `impossible` の `advancement grant`・`revoke` と報酬関数 | true | 未達成→達成→未達成を順に記録し、達成時だけ報酬カウンタが1増える。解除後の再付与で再度1増える |
| 6 | `using_item`、`inventory_changed`、`location`、`consume_item` と `interaction`・`attack` の NBT 監視・`data remove` | true | 各操作で対応する報酬フラグとクリックカウンタが0から1になり、誤アイテム・範囲外・別対象では0のまま。NBT 削除後の待機ではカウンタが増えない。全必須フラグ・カウンタとフラグ再付与の報酬2がそろうと次の入口が開く |
| 6 | `player_interacted_with_entity`（`interaction` を対象） | false | 通常クライアントで対象を右クリックすると報酬フラグ `click` が1になる。Carpet ではトリガーを通らないため自動試験の必須経路から外す（#409 の PM 決定）。#421 で実操作、#413 で入力注入による条件評価を確認 |
| 7 | `tellraw` の `run_command` から、`scoreboard players enable` 済みの `trigger` を実行。`function` を直接実行する選択肢と、看板のクリックでも別の選択を受け付ける | true | チャットの選択肢・看板それぞれを操作すると対応する結果スコア（1・2）と出口のブロックが一致する。直接実行の関数は本人を実行者とし、結果3・報酬1を記録する。無効な選択はスコアを変えず、再有効化前の再入力で追加作用が発生しない。3経路の成功で段階7・クリア印1・出口の空気と金ブロックを観測し、再操作でも報酬は1のまま |

テスト操作はボタンへの入力、移動、アイテムを落とす・使う、UIの選択など、プレイヤー操作に対応させる。#408〜#410 のプレイヤー観測では #458 の手段を使う。サーバー試験で UI の操作自体を再現できない場合は、選択後の処理と操作の観測を分け、後者を比較不能として記録する。進行に必須の比較が残るギミックは [ギミック単位の評価](evaluation.md) に従って未検証とする。看板・書見台の内容、クリック操作や表示の実クライアントでの確認も #421 に渡す。

### 区画の追加と実機での照合

`packages/bridge/src/representative-map/smoke.ts` は、ボタンを押すと段階スコアが 0 から 1 になり、ゴールに金ブロックが現れる最小例。再起動後もその状態が残り、再入力でも二重に進まないことを確かめる。準備済みの worktree で次を実行する。出力先の親は既存ディレクトリを使い、出力先自体は新しい名前を指定する。

```sh
node packages/bridge/src/representative-map/main.ts servers/representative-smoke --smoke
npm run test:servers -- packages/bridge/src/representative-map/smoke.servers.test.ts
```

区画1「ブロックの仕掛け」だけを生成するには `--blocks` を指定する。東へ進む6部屋に、コマンドブロック67個と関数284行を配置する。各部屋でボタンを押し、出現する看板と書見台を読んで指定されたレバーだけを上げる。橋を渡って感圧板を踏むと、床に模様が複製され、次の部屋への通路が開く。看板と書見台の本は床の設置条件から独立したコマンドブロックで、同じボタンから出す。最後の通路が開くと、段階スコア `repr_stage` が1になる。

```sh
node packages/bridge/src/representative-map/main.ts servers/representative-blocks --blocks
npm run test:servers -- packages/bridge/src/representative-map/blocks.servers.test.ts
```

区画1の自動試験はボタン・レバー・感圧板の動力状態を切り替え、実サーバー上で後続のレッドストーンとコマンドの動作を照合する。観測には看板の行、書見台のページ、橋の6ブロック、通路と複製先、段階スコアが含まれる。同じボタンで別々のコマンドブロックを起動し、看板の配置を比較できるようにした（#494）。クライアントでの操作と表示は #421 で確かめる。

区画2「進行管理」は区画1の出口から南へ曲がり、4つの継電室を順に進む。各室では看板のヒントから値3を選ぶ。赤のランプは誤入力、黄は予約中、青は取消、緑は開通を示す。最後の扉が開くと `repr_stage` が2になる。`--progress` を指定すると区画2だけを生成する。

```sh
node packages/bridge/src/representative-map/main.ts servers/representative-progress --progress
npm run test:servers -- packages/bridge/src/representative-map/progress.servers.test.ts
```

区画2の自動試験は各室の誤入力、値3の読み戻し、期限前の閉扉と期限後の開通、再入力後の状態を照合する。最初の室では取消後に期限を過ぎても予約関数が実行されないことと、再起動時に `load` が storage の値3を読み戻すことも確認する。

区画3「コマンドブロックの回路」は区画2の出口から西へ進み、6つの試験室を通る。73個のコマンドブロックと28行の関数を使う。各室で標的を有効化して除去し、レバーを上げてから下げ、比較器の入力2つのうち点灯する方を探す。要動力のリピートが動いた後、レバーが下がって正しいランプが点灯すると、常時実行のリピートが出口を開く。最後の出口では金ブロックが現れ、段階スコアが3になる。`--circuits` を指定すると区画3だけを生成する。

```sh
node packages/bridge/src/representative-map/main.ts servers/representative-circuits --circuits
npm run test:servers -- packages/bridge/src/representative-map/circuits.servers.test.ts
```

区画3の自動試験は空振りと標的ありの両方で非条件付きの記録が1、標的ありでのみ条件付きの記録が1となること、レバーを下げた後にカウンタが増えないこと、誤入力では消灯して扉が閉じたままであることを確かめる。変換レポートでは `kill` のチェーンが遅延実行に移され、比較器の入力用インパルスはネイティブのまま残ることを確認する。実機試験は両版の比較器出力を照合し、区画全体の結果も記録する。

区画4「エンティティ」は区画3の出口から北へ進み、アメジスト・銅・クォーツの3室を通る。コマンドブロック19個と関数101行を使う。各室で「1 準備」「2 移動」「3 確認」「4 片付け」の順に押す。「2 移動」は標識用の `marker` と対象の防具立てを移し、「3 確認」は `Pos` の変更後の位置、`NoGravity:1b` と所定の頭装備の ID を確かめる。「4 片付け」の後は対照の防具立てが1体残り、床の目印が青になる。樽から鍵を取り、白い台に正しい個数を1スタックで落とす。扉が開くと床の目印が水色になり、最後の出口で金ブロックと段階4を記録する。`text_display` と `interaction` は鍵台の横に置く。オプションを省略すると全9区画を接続する。

```sh
node packages/bridge/src/representative-map/main.ts /tmp/representative-entities --entities
node packages/bridge/src/representative-map/main.ts /tmp/representative-map
```

区画4の自動試験は、早すぎる操作、移動・装備確認・片付け、リセット、鍵の個数違い・種類違いと正解、成功後のボタン再入力を確かめる。誤った鍵は観測してから試験側で除去し、次の入力前に閉扉と観測状態の復元を確認する。鍵は両版の試験側から床に生成する。樽から取り出してプレイヤーが落とす操作と表示の見え方は #421 で確かめる。

区画6「進捗」は区画5の出口から西へ進み、北の出口を開く。`--advancements` で単独生成する。コマンドブロック3個・関数47行（計50行）。PM 決定の NBT 監視を入れたため型の配分は表の目安と異なり、`data remove` と出口の `setblock` も含む。「旗を付ける」「旗を外す」「旗を付ける」の順でフラグと報酬2をそろえ、樽のエメラルドを受け取り、矢を持って弓を使い、緑の床（20, -58, 40）に立ち、「空腹にする」のボタンで空腹になってからリンゴを食べる。手動プレイで詰まないよう、「空腹にする」のボタン（区画内のプレイヤーに空腹 255 を2秒）、順番を書いた看板、樽の予備のリンゴ・矢（4個ずつ）を置く（#806）。左の緑の台の透明な interaction を右クリック・左クリックする。右の赤の台は対照で進行しない。全必須条件で北の扉が開き `repr_stage=6` となる。自動試験のアイテム受け渡し・持ち替えは試験側のコマンドを使い、使用・消費・移動・クリックは Carpet の操作で記録する。空腹は試験側の `effect` ではなく、両版とも 「空腹にする」のボタンで付ける。

```sh
node packages/bridge/src/representative-map/main.ts /tmp/representative-advancements --advancements
npm run test:servers -- packages/bridge/src/representative-map/advancements.servers.test.ts
```

`advancements.java.json` が Java 正解、`advancements.bedrock.json` が変換済み BDS の現状。BDS では GameTest のプレイヤーが手に持ったアイテムを使い（`useItemInSlot`・`stopUsingItem`）、interaction の代替を攻撃する（`attackEntity`）。入力は `simulated-player.ts` の `simulatedInput` で送る。GameTest の右クリック（`interactWithEntity`）は `playerInteractWithEntity` を発火しない（#490・#491 の実測）ため、#409 の決定どおり、右クリックの後にプレイヤーと対象を指定した帰属付き入力を `runtime-probe.ts` の `interact` からランタイムのクリック処理（`dispatchEntityInteraction`）へ注入する（#732）。報酬スコアは書き換えず、`interaction` の NBT 更新、tick 関数の `data remove` による消費、`finish` 関数による出口の開放まで BDS で照合する。BE では注入したクリックで `click` 進捗も付き `click=1` になるが、Java の Carpet の偽プレイヤーはこのトリガーを通らないため、`interaction` 以降の観測では `scores.repr_adv.click` を既知の差分とする。通常クライアントで `playerInteractWithEntity` が届くことは #421 で確認する。弓・食事、樽からの受け取り、透明な対象の操作性も #421 の確認項目。`function representative:advancements/reset` は本人を実行者として区画を初期化し、再プレイ用の道具を渡す。

- 区画ごとに `Section` を定義し、マップの `sections` に進行順で追加する。`bounds` は両端を含み、ほかの区画と重ならないようにする。現在の読み込み範囲は X・Z が 0〜63。`setup` に床・壁・入口・出口の初期配置、`datapack` に関数とタグ、`commandBlocks` と `buttons` に操作盤を置く。関数名は区画ごとに分け、共有のスコアなどはマップの `setup` に置く。区画を順番に開く条件と次の入口を開ける処理は、各区画のコマンドと配置に記述する。
- `start` と `finish` に開始時・終了時の `observe` と `required` を定義する。例えば `scores.repr_stage.stage` と `blocks.8,-60,4` を必須にできる。`steps` にボタン押下、tick 待ち、途中の `checkpoint` を順に記述する。保存を確かめる区画は、観測の間に `{ restart: true }` を置く。プレイヤー入力は `input.java` / `input.bedrock`、共通ブリッジにない観測はチェックポイントの `extra` で両版の処理を渡す。
- BE で操作できない区画には理由を `bedrockPending` に書く。Java は全区画を記録する。BDS は指定区画の手前まで順に操作し、以降を理由付きの「BE 未実行」として記録する。BDS の実行エラーや照合の不一致はテストで失敗させる。
- プレイヤーが読む文（看板・本・タイトル・チャット・道具の名前など）は日本語で書き、次の操作がわかるようにする（#1600）。看板の1行は全角10文字まで（Java の幅 90 px。`representative-map.test.ts` が確かめる）。スコア・タグ・関数の ID は英語のままにする。
- 実機テストは区画ごとに `*.servers.test.ts` を1ファイル置き、対象区画だけのマップを実行する。必要ならその区画に入る時点の段階をマップの `setup` で初期化する。#420 の通しテストは `full.servers.test.ts`（#733）で、全9区画を1ワールドで変換して BDS で順に進め、全区画を `bedrock-baseline.json` と突き合わせる。あわせて変換レポートの `UNCLASSIFIED` が0件で、警告コード別の件数と hazard の種類別の件数が想定どおりであることを確かめる。想定が変わったら、新しい警告と BDS の照合結果を見比べてから同じ PR で更新する。約9分かかるため CI では単独ジョブにする（`tools/server-test-durations.json` の `solo`）。照合に加え、Java で観測した値が区画の成功条件を満たすこともテストで確かめる。

出力の `java-world/` は入力前の初期ワールドで、そのコピーを変換した `bedrock-world/` も入力前の状態で残る。`java.json` に区画とチェックポイント順の Java 正解を、`bedrock.json` に BDS の観測・照合結果・実行時間を保存する。変換の詳細は `bedrock-world.report.json` と `bedrock-world.report.md` に残り、`bedrock.json` の `report` に警告コード別の件数・`UNCLASSIFIED` の警告・`commands.hazards` を要約する。各区画の `tickCost` は、その区画を操作した間のランタイムの tick ごとの `runTick`・`commitState` の時間と tick の開始間隔、区画の終わりの動的プロパティの量。BDS の照合が途中で失敗した場合は `bedrock.log` にサーバーのログを残す。

BDS は実時間で進むため、試験の環境として BDS の起動・再起動ごとに `domobspawning` を切って敵対モブを片付け、試験用プレイヤーを Java の偽プレイヤーと同じマップのスポーン位置に置く。ブリッジの既定位置（8.5, -59, 8.5）は区画1の中にあり、通しの実行では区画5の開始時に試験用プレイヤーがエンティティの一覧から消え、観測が失敗した（#733）。原因は区画1の中での窒息か敵対モブと推定し、両方の対策で通った。Java も通しでは数千 tick 進むため敵対モブが湧き、区画6の途中にスケルトンが偽プレイヤーを射殺して Java の正解が崩れた（#420）。そのため全ての代表マップの初期設定に `gamerule spawn_mobs false`・`advance_time false`・`time set noon` を入れる（`run.ts` の `mapRules`、#806）。変換の入力にも入り、実クライアントの通しプレイ（#421）でも敵対モブが湧かない。BE では `domobspawning`・`dodaylightcycle` が false になる（`export.servers.test.ts`）。時刻は移らず日の出直後で止まる（#654）。

実クライアント取込用の `.mcworld` は `node packages/bridge/src/representative-map/main.ts --export <新しい出力.mcworld>` で、照合と同じ初期ワールドから作る。手順と確認表は [output-validation.md](output-validation.md#代表マップの通しプレイ421)。

### 区画8「データと容器」（#899）

区画7の金ブロックから北へ抜け、東へ進む（x 12〜29、z 15〜17）。「鍵を作る」（16 -57 16）でチェスト（18 -57 15）の棒をトリップワイヤーフックに変更する。`execute if data block` が中身を確認すると最初の扉が開き、`data merge entity` が表示を「鍵ができた」に切り替える。水色の羊毛の上（24 -57 16）を右クリックすると、記録を読んで消し、名前・説明・カスタムデータ付きのハサミを `give`、木の剣を `item replace` で渡す。

ハサミを持ち物に残したまま、ホットバーの2番に入った 「中継の取っ手」を選ぶ。`Inventory` と `SelectedItem` を合わせて判定し、出口を開けて段階を8に進める。実機試験では、違うスロットを選んでいる間は扉が閉じたままであり、クリック記録の消去後にカウンタが増えないことを確認する。BDS では #409・#732 と同じ帰属付き入力を使う。通常クライアントからの右クリックと文字の描画は #421 の確認表にある。

### 区画9「報酬と規則」（#899）

区画8の出口から東へ進む（x 30〜52、z 15〜17）。「物資を受け取る」（32 -57 16）を押すと、固定のルートテーブルからラピスラズリと金のリンゴを受け取り、チェスト（35 -57 15）に鉄インゴット2個が入る。再操作で報酬は増えない。ラピスラズリの入手、金のリンゴの消費、黄緑色の床（x 39〜40）への移動、標的のニワトリの討伐で、それぞれの進捗の報酬関数が1回動く。

「出口を試す」（48 -57 16）は `gamerule minecraft:keep_inventory` の照会結果をスコアに格納する。ルールが無効なら四つの進捗を達成していても閉じたまま。「持ち物の保持を有効にする」（46 -57 16）を押してから「出口を試す」を押すと、出口が開き、金ブロックと段階9を記録する。

単独で記録・照合するには、準備済み worktree で次のコマンドを使う。`JE2BE_RECORD=1` を付けて実機テストを実行すると単独区画の Java 正解を再記録する。通しの実機テストも区画8・9の Java 観測を同じ記録と照合する。

```sh
node packages/bridge/src/representative-map/main.ts servers/representative-data --data-room
node packages/bridge/src/representative-map/main.ts servers/representative-reward --reward-room
npm run test:servers -- packages/bridge/src/representative-map/data-room.servers.test.ts packages/bridge/src/representative-map/reward-room.servers.test.ts
```

### #420 に要る Issue

| 区画 | 要る Issue と範囲 |
| --- | --- |
| 1 ブロック | #19・#400（起動後の書き込みと後続条件）、#377・#387（条件と操作モード）、#494（コマンド設置の看板テキスト）・#495（書見台の本）。設置済みの地形とは別に、プレイ中に書き込まれる内容が必要 |
| 2 進行管理 | #452（具体化したマクロ行の委譲）、#470（予約関数から目印のブロックを読む）、#509（BDS での storage の直接観測）。objective は全区画を合わせて最大32個、storage は最大8 ID を目安にし、#391 の約500単位の推定上限から十分離す。#391 は区画の依存外 |
| 3 回路 | #19・#400 と #418（#93 の案1と同一 tick の実行順を仕様として参照する）。区画の比較器は独立したネイティブ回路に置く。`deferred` の先頭やランタイムに移したチェーンの2個目以降を読む比較器は、[#488](https://github.com/tapu18/silkport/issues/488) の決定に従い、消灯のままとして変換レポートで警告する（[設計 5.5](design.md#55-起動口)） |
| 4 エンティティ | #346（移動・タグ・削除）、#380（位置の書き込み）、#381・#513（フラグの読み書きと重力の制約）、#382（装備の読み取り）、#449・#459・#460（NBT 付き召喚）、#482（鍵の `nbt=` 判定）、#500（`marker` の代替）。`text_display` と `interaction` は #503・#491 を参照。防具立ては座標とヨーを使い、tick をまたぐピッチ保持（#427）は区画の依存外 |
| 5 プレイヤー | #458（操作・観測）、#417（装備の名前・説明付きの受け渡し）、#724（プレイヤーが入力する `trigger`）。鍵の成功条件は種類・個数・スロットで定義 |
| 6 進捗 | #412・#413（進捗状態と条件）、#458（プレイヤー操作）、#491（interaction の NBT・操作）。クリック進捗の通常クライアント確認は #421 |
| 7 クリックUI | #416（選択実行）、#446（`players enable`）、#458（プレイヤー操作）、#724（チャット経路の `trigger`）、#589（看板のクリック）。フォームの実選択は #590 |

#483 のうち書見台（6本）と看板（5本）は、頻度と進行の役割から採用する。看板のクリックは区画7の設置済み看板で独立して確かめる。容器の NBT と汎用の `data … block` は区画8、ルートテーブルは区画9で確かめる（#899）。predicate は段階1の範囲に含めるが、区画8・9 の仕様には明示されていないため、個別の照合（#582、#914）で確かめる。構造ブロックの NBT は引き続き依存外（段階2、#607）。データパックの対象版は Java 26.3 とし、受理済みの形式を使う。#432 の特殊な `max_format` は代表マップの依存外で、許諾作品（#48）では作品ごとに形式を確認する。

## 根拠と再現手順

調査の基準は main の `8e39a6d`、ローカルの非公開 ZIP 19本。ZIP 1本を集計単位とし、`dump_commands.py` の出力が300〜2,500行（両端含む）の11本を抽出順で M01〜M11 とした。次表は各作品の行数と、その型を含む作品数。進捗・predicate・ルートテーブルは定義ファイル数、進捗の trigger は条件定義の出現回数。下位分類や引数検出は親の行と重複し、複数の引数検出が同じ行に当たることもある。

| 型 | M01 | M02 | M03 | M04 | M05 | M06 | M07 | M08 | M09 | M10 | M11 | 合計 | 本数 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `総行数` | 603 | 2473 | 1309 | 350 | 343 | 723 | 501 | 674 | 925 | 1607 | 2155 | 11663 | 11 |
| `cb` | 16 | 0 | 162 | 24 | 1 | 310 | 0 | 8 | 0 | 1607 | 182 | 2310 | 8 |
| `fn` | 587 | 2473 | 1147 | 326 | 342 | 413 | 501 | 666 | 925 | 0 | 1973 | 9353 | 10 |
| `in-scope cb` | 16 | 0 | 162 | 24 | 1 | 241 | 0 | 6 | 0 | 1296 | 159 | 1905 | 8 |
| `in-scope fn` | 567 | 2430 | 1059 | 314 | 317 | 310 | 501 | 645 | 805 | 0 | 1189 | 8137 | 10 |
| `setblock` | 50 | 1013 | 62 | 103 | 99 | 129 | 8 | 25 | 19 | 447 | 351 | 2306 | 11 |
| `fill` | 48 | 681 | 38 | 1 | 8 | 84 | 19 | 5 | 11 | 71 | 61 | 1027 | 11 |
| `clone` | 1 | 0 | 83 | 1 | 0 | 52 | 8 | 2 | 2 | 120 | 182 | 451 | 9 |
| `function` | 61 | 97 | 198 | 11 | 23 | 93 | 73 | 201 | 352 | 0 | 88 | 1197 | 10 |
| `scoreboard` | 110 | 124 | 161 | 76 | 22 | 10 | 21 | 115 | 151 | 63 | 161 | 1014 | 11 |
| `data` | 9 | 171 | 156 | 1 | 15 | 15 | 26 | 64 | 73 | 3 | 0 | 533 | 10 |
| `schedule` | 19 | 4 | 0 | 0 | 12 | 23 | 6 | 6 | 2 | 0 | 5 | 77 | 8 |
| `return` | 27 | 20 | 0 | 0 | 0 | 6 | 40 | 15 | 0 | 0 | 0 | 108 | 5 |
| `summon` | 32 | 126 | 16 | 65 | 74 | 0 | 54 | 19 | 27 | 94 | 43 | 550 | 10 |
| `tp` | 12 | 2 | 157 | 31 | 8 | 44 | 53 | 10 | 27 | 55 | 73 | 472 | 11 |
| `tag` | 28 | 9 | 5 | 1 | 3 | 2 | 164 | 6 | 81 | 11 | 52 | 362 | 11 |
| `kill` | 19 | 6 | 14 | 13 | 14 | 3 | 8 | 18 | 19 | 45 | 25 | 184 | 11 |
| `tellraw` | 44 | 54 | 157 | 7 | 4 | 44 | 3 | 0 | 4 | 292 | 155 | 764 | 10 |
| `title` | 29 | 30 | 15 | 1 | 18 | 8 | 1 | 6 | 7 | 11 | 11 | 137 | 11 |
| `give` | 2 | 0 | 35 | 1 | 0 | 7 | 1 | 3 | 0 | 8 | 17 | 74 | 8 |
| `item` | 13 | 51 | 1 | 0 | 3 | 0 | 4 | 0 | 0 | 5 | 36 | 113 | 7 |
| `clear` | 6 | 4 | 1 | 2 | 0 | 8 | 3 | 9 | 2 | 3 | 13 | 51 | 10 |
| `effect` | 11 | 4 | 5 | 2 | 4 | 4 | 0 | 5 | 4 | 31 | 25 | 95 | 10 |
| `spawnpoint` | 4 | 1 | 4 | 0 | 0 | 13 | 0 | 5 | 2 | 4 | 0 | 33 | 7 |
| `gamemode` | 9 | 2 | 2 | 1 | 1 | 0 | 1 | 1 | 1 | 1 | 5 | 24 | 10 |
| `trigger` | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `advancement` | 0 | 0 | 33 | 0 | 0 | 0 | 0 | 9 | 1 | 0 | 0 | 43 | 3 |
| `playsound` | 20 | 32 | 38 | 9 | 17 | 112 | 0 | 18 | 42 | 249 | 425 | 962 | 10 |
| `particle` | 0 | 11 | 50 | 3 | 8 | 60 | 0 | 5 | 78 | 62 | 382 | 659 | 9 |
| `advancement definition` | 0 | 0 | 67 | 0 | 0 | 0 | 0 | 11 | 4 | 0 | 0 | 82 | 3 |
| `click` | 2 | 11 | 0 | 0 | 5 | 0 | 0 | 0 | 0 | 89 | 0 | 107 | 4 |
| `condition data block` | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 15 | 3 | 0 | 0 | 18 | 2 |
| `container NBT` | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 5 | 11 | 0 | 16 | 2 |
| `data block` | 0 | 11 | 0 | 0 | 0 | 0 | 2 | 42 | 2 | 0 | 0 | 57 | 4 |
| `data entity` | 4 | 160 | 156 | 1 | 15 | 3 | 23 | 15 | 69 | 3 | 0 | 449 | 10 |
| `data entity equipment` | 0 | 4 | 6 | 0 | 0 | 0 | 2 | 0 | 1 | 0 | 0 | 13 | 4 |
| `data entity flags` | 0 | 0 | 1 | 0 | 1 | 0 | 0 | 4 | 49 | 0 | 0 | 55 | 4 |
| `data entity pose` | 4 | 0 | 0 | 1 | 0 | 0 | 12 | 0 | 9 | 0 | 0 | 26 | 4 |
| `data storage` | 5 | 0 | 0 | 0 | 0 | 12 | 1 | 7 | 2 | 0 | 0 | 27 | 5 |
| `lectern NBT` | 1 | 3 | 1 | 0 | 0 | 0 | 0 | 0 | 2 | 5 | 12 | 24 | 6 |
| `loot_table definition` | 4 | 0 | 0 | 0 | 0 | 0 | 1 | 33 | 0 | 0 | 0 | 38 | 3 |
| `nbt=` | 1 | 1 | 49 | 0 | 1 | 10 | 3 | 4 | 8 | 20 | 92 | 189 | 10 |
| `nbt= cb` | 0 | 0 | 39 | 0 | 0 | 0 | 0 | 0 | 0 | 20 | 0 | 59 | 2 |
| `nbt= fn` | 1 | 1 | 10 | 0 | 1 | 10 | 3 | 4 | 8 | 0 | 92 | 130 | 9 |
| `other` | 49 | 31 | 78 | 21 | 10 | 6 | 8 | 127 | 20 | 32 | 45 | 427 | 11 |
| `predicate definition` | 0 | 0 | 0 | 0 | 0 | 1 | 0 | 1 | 2 | 0 | 0 | 4 | 3 |
| `sign NBT` | 1 | 14 | 2 | 0 | 3 | 0 | 0 | 0 | 0 | 82 | 0 | 102 | 5 |
| `trigger consume_item` | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | 0 | 0 | 0 | 2 | 1 |
| `trigger impossible` | 0 | 0 | 56 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 56 | 1 |
| `trigger inventory_changed` | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 9 | 0 | 0 | 0 | 9 | 1 |
| `trigger location` | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 4 | 0 | 0 | 4 | 1 |
| `trigger using_item` | 0 | 0 | 11 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 11 | 1 |

`execute … run` をたどる集計で、#402 の初回メモと比べると `function` は1,197行、`tellraw` は764行になった。ここでは `return run` を `return` に含め、初回メモの実装は未確認。引数の集計は静的な文字列・トークンの目安で、文法解決や実際のプレイ中の使用までは確認していない。たとえば `data entity` の449行は直接対象を entity にするもの。位置・向き・速度のキーに当たる26行、名前・タグ・フラグの55行、装備・アイテムの13行はそれぞれ4作品に分布する。別の対象から entity を参照する形などはこの内訳の外にある。鍵の `Item.id`・`Item.count` を選んだ根拠は #482 の内訳（合わせて6作品）。#483 の件数は対応判定も含む集計で、この表では型の出現だけを数える。

リポジトリのルートで実行する。入力は手元の配布 ZIP を置いたディレクトリを指定し、集計には Python 3 を使う。中間ファイルとエラー出力も非公開の一時ディレクトリに置く。共有するのは最後の集計表だけ。

```sh
umask 077
scratch=$(mktemp -d)
sample=/path/to/sample-map
python3 -I scripts/dump_commands.py "$sample" > "$scratch/commands.jsonl" 2> "$scratch/dump.log"
test ! -s "$scratch/dump.log" # 警告があればローカルで確認してから集計する
python3 -I scripts/survey_corpus.py "$sample" \
  --commands "$scratch/survey.jsonl" --definitions "$scratch/definitions.jsonl" \
  > "$scratch/survey-summary.json"
python3 -I - "$scratch" <<'PY'
import json, re, sys
from collections import Counter, defaultdict
from pathlib import Path

sys.path.insert(0, str(Path("scripts").resolve()))
from command_patterns import tokenize

def vanilla(value):
    return re.sub(r"^minecraft:", "", value)

scratch = Path(sys.argv[1])
rows = [json.loads(line) for line in (scratch / "commands.jsonl").open()]
sizes = Counter(r["map"] for r in rows)
maps = [i for i in sorted(sizes) if 300 <= sizes[i] <= 2500]
counts = {i: Counter() for i in maps}
families = """setblock fill clone function scoreboard data schedule return summon tp tag kill
              tellraw title give item clear effect spawnpoint gamemode trigger advancement
              playsound particle""".split()
for row in rows:
    i, source = row["map"], row["source"]
    if i not in counts:
        continue
    c = counts[i]
    c[source] += 1
    command = row["cmd"].strip().lstrip("/$").strip().lstrip("/")
    full = tokenize(command)
    t = full
    while t and vanilla(t[0]) == "execute" and "run" in t:
        t = t[t.index("run") + 1:]
    head = vanilla(t[0]) if t else ""
    c[head if head in families else "other"] += 1
    if head not in {"playsound", "particle"}:
        c["in-scope " + source] += 1
    if re.search(r"@[paresn]\s*\[.*?\bnbt\s*=", command):
        c["nbt="] += 1
        c["nbt= " + source] += 1
    if re.search(r"""\bclick_?event\b(?:\\?["'])?\s*:""", command, re.I):
        c["click"] += 1
    if head == "setblock" and len(t) > 4 and "{" in t[4]:
        block = vanilla(re.split(r"[\[{]", t[4], 1)[0])
        if block.endswith("_sign"):
            c["sign NBT"] += 1
        if block == "lectern":
            c["lectern NBT"] += 1
        if block in {"chest", "trapped_chest", "barrel", "furnace", "shulker_box"} or block.endswith("_shulker_box"):
            c["container NBT"] += 1
    if head == "data":
        if len(t) > 2 and t[2] in {"block", "entity", "storage"}:
            c["data " + t[2]] += 1
        if t[2:3] == ["entity"]:
            for label, keys in {
                "pose": "Pos Rotation Motion",
                "flags": "CustomName Tags NoGravity Invulnerable Silent NoAI",
                "equipment": "Item equipment ArmorItems HandItems",
            }.items():
                if re.search(r"\b(?:" + "|".join(keys.split()) + r")\b", " ".join(t[4:])):
                    c["data entity " + label] += 1
    if any(full[j:j+3] in (["if", "data", "block"], ["unless", "data", "block"])
           for j in range(len(full))):
        c["condition data block"] += 1

for row in map(json.loads, (scratch / "definitions.jsonl").open()):
    if row["map"] not in counts:
        continue
    c = counts[row["map"]]
    category = row["category"]
    c[category + " definition"] += 1
    if category == "advancement":
        triggers = {"impossible", "using_item", "inventory_changed", "location", "consume_item",
                    "player_interacted_with_entity", "player_hurt_entity"}
        for criterion in row["definition"].get("criteria", {}).values():
            trigger = vanilla(criterion.get("trigger", ""))
            c["trigger " + (trigger if trigger in triggers else "other")] += 1

keys = ["cb", "fn", "in-scope cb", "in-scope fn", *families,
        *sorted(set().union(*counts.values()) - set(families) - {"cb", "fn", "in-scope cb", "in-scope fn"})]
print("型 | " + " | ".join(f"M{j:02}" for j in range(1, len(maps) + 1)) + " | 合計 | 本数")
print("総行数 | " + " | ".join(str(sizes[i]) for i in maps) + f" | {sum(sizes[i] for i in maps)} | {len(maps)}")
for key in keys:
    values = [counts[i][key] for i in maps]
    print(f"{key} | " + " | ".join(map(str, values)) + f" | {sum(values)} | {sum(v > 0 for v in values)}")
PY
```

### 区画7の生成と検証（#410）

```sh
node packages/bridge/src/representative-map/main.ts servers/representative-click-ui --click-ui
npm run test:servers -- packages/bridge/src/representative-map/click-ui.servers.test.ts
```

`click-ui.ts` の `clickUiSection` が区画の定義。座標 (12,-59,18)〜(22,-55,28) に床・入口用メニューボタン・クリック看板・出口を生成し、単独実行では段階6から始める。`main.ts` の既定では `reward-room.ts` の `representativeMap` を使い、全9区画を通す。範囲・ボタン・関数 ID・進捗 ID の重複は `representative-map.test.ts` で検査する。文面と関数はこの区画専用に作ったもので、配布マップの文面は使わない。

正解は `click-ui.java.json`、BEの初期値・最終値と入力の実行状況の記録は `click-ui.bedrock.json`。Carpet の偽プレイヤー `ReprClick` を OP にし、ボタンでメニューを出す。チャットUIは Carpet でクリックできないため、定義した選択肢の命令を `execute as … at @s` で再生して選択後を観測する。この再生は RCON の権限を使うため、OP/非OPの差そのものの試験ではない。直接 `function` をクリックする場合の OP 前提の実測は #415（`poc/tellraw-click/java.servers.test.ts`）。看板には構造化テキストと `allow_op_features:1b` を保存する。偽プレイヤーを移動し、向きを合わせて実際に右クリックする。

開始、誤選択、ロック中の入力、再有効化後の選択、連打、直接関数、関数の連打、看板、完了後の再操作、出口を記録する。`required` は段階・結果スコア・実行者のプレイヤー判定・報酬数・クリア印・出口と金ブロック。チャットの結果1、看板2、直接関数3がそろって初めて出口が開く。チャットの表示と実クリックは #421 で確認する。

BE は変換した初期ワールドを BDS で起動して各観測点を読む。Java と同じく選択肢の命令を本人として再生し、`function` はランタイムの `je2be:run` を GameTest のプレイヤーを実行者として呼ぶ（#699）。プレイヤーが入力する `trigger` は、変換後の入口 `/je2be:trigger` を GameTest のプレイヤー本人の `runCommand` で実行する（#724）。変換したフォームは GameTest のプレイヤーでは応答できない（#590）。看板は、GameTest のプレイヤーを Java と同じ位置・向きに移し、棒を持って看板の南面を右クリック（`useItemOnBlock`）して、変換済みのクリック命令を `playerInteractWithBlock` から実行する（#589 の実装、#746 で接続）。既知の不一致でも CLI は生成物を保存し終了コード1を返す。

### 区画5「プレイヤーへの作用」（#408）

`--players` で区画5のみを生成する。省略時の区画1〜5では、区画4の北側出口から東への通路で接続する。3つのステーションにコマンドブロック19個・関数84行を置く。各室で「道具を受け取る」→「鍵を使う」→「元に戻す」の順に押し、`/trigger repr_ready set 1` で扉を開ける。「説明を読む」は手順を表示し、「やり直す」は完了前の装備・効果・モードを初期化する。最後の開通で `repr_stage` が5、出口の床が金ブロックになる。

```sh
node packages/bridge/src/representative-map/main.ts /tmp/representative-players --players
npm run test:servers -- packages/bridge/src/representative-map/players.servers.test.ts
```

試験は Carpet の偽プレイヤーと BDS の GameTest プレイヤーを使う。入力前・誤った順序・装備後・再入力・リセット・鍵使用後・効果解除後・開通後を観測する。必須の観測は hotbar 0 の鉄の剣1個と名前/説明、hotbar 1 の鍵2個→1個、対照の石3個、speed の無期限/強度0〜2と解除、Adventure→Survival、各室の保存リスポーン位置、段階スコア、扉と床の目印。復帰位置は保存値の観測であり、死亡からの復帰操作は #421 で確認する。`players.java.json` は32チェックポイントの正解、`players.bedrock.json` は変換した初期ワールドでの現状を記録する。Java 正解の再記録は `JE2BE_RECORD=1` を付ける。

BDS の trigger 入力は未実行で、代わりのスコア書き込みはしない。プレイヤーが入力する `trigger` の BE の入口は #724 で作る。title・tellraw・サイドバーは進行に必須とせず、表示の見え方と実際のボタン操作は #421 で確認する。

### BDS の一致点の基準（全9区画、#536・#699）

`packages/bridge/src/representative-map/bedrock-baseline.json` を区画単独の実機テストで検査する。全9区画の237観測点を登録する。`matched` は `comparison.passed` が安定して true になる観測点の ID、`unmatched` はそれ以外の ID と受け持ち Issue 番号の配列。`null` は **受け持ちなし** を明示する。番号は調査・修正の引き継ぎ先であり、その Issue だけで必ず全差分が解消するという意味ではない。Java の正解にある全 ID を、この2つに重複なく登録する。観測点の追加・削除・改名も更新漏れでテストが失敗する。

基準の一致点が1点でも不一致・比較不能・欠落になれば実機テストを失敗にする。新しく一致した ID は `BDS baseline …: 新しく一致` に出す。区画全体の不一致を許容していても、既存の一致点の退行は許容しない。これは全区画の一致を求める #420 の途中の基準である。

| 区画・差分 | 受け持ちを割り当てる根拠 |
| --- | --- |
| blocks: 扉・レバーの状態の逆引き | #508 で `before-button`・`wrong-lever` が一致した（main `630cec9` 取り込み後、3回実測）。#695 で看板の水没と書見台の本の有無を BE の観測から決め、clues の看板・書見台が比較できるようになった。書見台の `has_book` の条件もランタイムで決まる。#722 で、同じボタンで同じ tick に起動する tick の最後のチェーンを Java の隣接更新の順に並べ、clues の扉が開くようになった。全37点が一致（3回実測） |
| blocks: 橋・通路・段階更新 | #691 で、床レバーの条件が Geyser 表の `open_bit` の反転で曖昧になり、リピートが橋を出さなかった原因を直した。扉が開いた部屋では、橋・引っ込み・通路が Java と同じに動く（#695 の実機テスト）。#722 で clues の扉が毎回開き、`bridge`・`passage`・`after-repeat-input` も一致した |
| progress: マクロで置く目印・開通 | #692 で、具体化した目印の `setblock` を変換時に集めた対応行で BE に委譲し、全28点が一致した（3回実測）。旧受け持ち #452・#470・#509 |
| circuits: 正しい入力での開門・退出 | #691 のレバー条件の修正で門が開き、`exit` が一致した（3回実測）。#693 で `signal-right`・`repeated` の残る差分がカウンタの絶対値だけと確かめ、全56点を一致に移した。旧受け持ち #470 |
| entities: marker の種類 | #694 で、BDS の観測の型 ID を core の `javaEntityType` で Java の ID にそろえ（`je2be:marker`→`minecraft:marker` など）、3部屋の `prepared`・`routed`・`inspected` が一致した。全41点が一致（3回実測） |
| entities: 装備・鍵と後続の進行 | #690 で、nbt= 付きセレクタの `kill` をランタイムで実行し、3部屋の `ready`〜`repeated` と `exit` が一致した。残っていた `prepared`・`routed`・`inspected` の差分は marker の種類だけで、#694 で一致した。実機テストは9回中1回基準の検査に失敗し、BE だけで落ちる兜のアイテムとの関係を #709 で調べる。旧受け持ち #459・#460・#500・#513・#671 |
| players: 室の完了（trigger）以降 | 各室の装備・鍵・復帰までの9点が一致（#699、3回実測）。`trigger repr_ready set 1` を入力する BE の入口がなく、`room1-complete` 以降の23点が進まない（#724） |
| advancements: 右クリック以降 | アイテム使用・消費・位置・攻撃を GameTest のプレイヤーで入力し、`consume` までの14点が一致（#699、3回実測）。GameTest の右クリックは `playerInteractWithEntity` を発火しないため `interaction` が0のまま、出口も開かない。通常クライアントの右クリックで確かめる（#421） |
| click-ui: trigger・看板 | `function` の選択は BDS で実行され、`direct` の実行者・結果・報酬は一致する。チャット経路の trigger は #724 で一致した。#746 で GameTest のプレイヤーの右クリックを看板（#589）に接続し、`sign`・`completed-repeat`・`exit` も一致して全10点が一致（3回実測）。旧受け持ち #589 |
| data-room: 容器・表示の NBT、クリック、持ち物 | 鍵と最初の扉、表示の文字を確認し、クリックによる支給は1回。名前・説明付きの道具の個数と、選択を変えた後の出口を照合する。単独・通しで試験プレイヤーの初期状態をそろえる |
| reward-room: ルートテーブル・進捗・ゲームルール | チェストの個数と手持ち、四つの報酬関数の回数、照会値0・1での出口を照合する。単独・通しで試験プレイヤーの初期状態をそろえる |
| circuits: 動作中のカウンタの絶対値 | BDS は観測中も tick が進むため Java より多く、実行ごとに変わる（#406、#693）。`powered` 以降の観測点で `Checkpoint.known` に入れ、差分として数えない。リピート中の増加と停止後に増えないことは両版の実機 assertion が検査する |

機能の PR で一致点が増えたら、**同じ PR で基準を更新する**。

1. 準備済みの worktree で `npm run test:servers -- packages/bridge/src/representative-map/blocks.servers.test.ts packages/bridge/src/representative-map/progress.servers.test.ts packages/bridge/src/representative-map/circuits.servers.test.ts packages/bridge/src/representative-map/entities.servers.test.ts packages/bridge/src/representative-map/players.servers.test.ts packages/bridge/src/representative-map/advancements.servers.test.ts packages/bridge/src/representative-map/click-ui.servers.test.ts packages/bridge/src/representative-map/data-room.servers.test.ts packages/bridge/src/representative-map/reward-room.servers.test.ts` を実行する。`BDS baseline` に現在の一致 ID と新しい一致 ID が出る。
2. 新しい一致を機能の変更・比較差分と突き合わせる。詳細が必要なら `node packages/bridge/src/representative-map/main.ts <新規出力先> --blocks`（または `--progress` / `--circuits` / `--entities` / `--players` / `--advancements` / `--click-ui` / `--data-room` / `--reward-room`）で `bedrock.json` の各 `comparison` を確認する。不一致が残れば CLI の終了コード1は正常な記録結果である。
3. 安定した ID を `unmatched` から除いて `matched` に移す。該当する区画の実機テストを新規ワールドから3回流し、毎回その ID が一致することを確認する。時間依存の値で偶然一致する ID は移さない。測り方で決まる値（BE で tick を止められないなど）は、観測点の `known` に理由付きで入れてから移す。`known` は必須観測には指定できない。受け持ち番号は残る実際の差分に応じて見直す。受け持ち不明なら null にし、該当 Issue に一覧をコメントする。
4. `npm run check` を実行し、3回の一致と変更した ID を PR に記録する。退行時に基準を減らして通す更新はせず、原因を調査する。仕様として観測点を変える場合は理由と影響を同じ PR に記録する。

区画5〜7の BDS 入力は、GameTest のプレイヤーで送れるものだけを使う（`simulated-player.ts` の `simulatedInput`、関数の選択は `je2be:run`、`trigger` はプレイヤー本人の `/je2be:trigger`）。通常クライアントでしか届かない入力や未実装の入口を、期待スコアの書き込みで代用しない。
