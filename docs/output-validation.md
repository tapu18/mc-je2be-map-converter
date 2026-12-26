# 生成物の検証範囲（#68）

変換器が出すワールドを、検証ブリッジが設定を補わずに起動して確かめる。
通常の調査用ワールドの補助設定と、製品の出力に必要な設定を区別する。

## 設定と補助の区分

| 対象 | 区分・扱い |
| --- | --- |
| 生成した初期化パックとその有効化参照 | 変換器の出力。Javaの偽プレイヤーのスコアを初回に再注入する |
| cheatsEnabled、commandsEnabled、commandblocksenabled | 変換器の出力。移植したCBとランタイムのコマンド実行に必要 |
| 実験設定（Beta APIs など） | 変換器は足さない。生成パックは固定版の安定版 Script API だけを使う（#601）。`output-world.servers.test.ts` で、Beta APIs なしで初期化パックが動き、保存後の level.dat に実験フラグが立たないことを確かめる |
| bridge-packと観測リクエスト | テスト用の観測補助。配布する製品ワールドには入れない。スコアの不足を補わない |
| 検証用structureパック | 調査用にCBを配置するための補助。変換後のCBを再作成するためには使わない |
| tickingarea | サーバーにプレイヤーがいない状態でCB等を観測するための補助。利用者のプレイヤー周辺の読み込みや製品に常時読み込まれる範囲を保証するものではない |
| BDSのオフライン・空きポート・ログ設定 | テスト環境の設定。製品ワールドの仕様ではない |
| BDSのallow-cheats | 通常の調査ではtrue。preserveでは出力のcheatsEnabledを読むため、不足をtrueに補わない |
| ワールドの取り込み、利用者による起動操作・移動、保存再読込 | 実クライアントで確認する項目。サーバーテストで代用しない |

`BedrockServer.start({ world, worldSettings: "preserve" })` はlevel.datの実験・コマンド許可を変更しない。
観測パックの追加は行う。`tickingArea: false` では読み込み範囲も追加しない。
変換を通すシナリオはpreserveを使い、CBの観測用tickingareaを使ったことは範囲の制約として残す。

## 自動スモークテスト

`packages/bridge/src/output-world.servers.test.ts` は自作scores-chainワールドを実際に変換して確認する。

- 読み込み範囲も設定も補わずに初期化パックが動き、keptのスコアが42になる。
- BDSのtickingarea一覧で観測用の領域がないことを確認する。
- スコアを99へ変更して保存再起動しても99のままで、初期化パックは再注入しない。
- 初期化パックの有効化参照を欠いたワールドではスコアが復元されない。観測パックが代わりに復元してしまわない。
- 出力の level.dat に Beta APIs の実験フラグがなく、その状態で上記が動く。Beta APIs を有効にして保存したワールドから実験フラグを外しても、状態と初期化パックの読み込みが保たれる（#601）。

初期測定では、従来の生成物にはBeta APIsがなく、設定を補わずに起動すると初期化パックも観測パックも
依存APIエラーで読み込まれなかった（2026-11-17）。これを変換器の出力設定で修正した。その後、#601 で生成パックを安定版 Script API へ移し、Beta APIs は出力しなくなった。
この検証はスコアの初期化と保持の確認であり、地形・エンティティ・全コマンドの対応を保証しない。

出力スモーク1本と、4シナリオのJava/BE計8本を3回連続成功した
（141.26 / 141.00 / 153.47秒、2026-11-17）。

## 必須観測と差分

変換を通す受け入れシナリオには `requiredObservations` を宣言する。
正規化後のパスを使い、`scores.t`、`blocks`、`entities` のように指定する。配下の差分・比較不能も必須に含む。
必須のパスが両版のどちらかにない場合は不足とし、比較不能な必須項目も失敗にする。
調査用シナリオは宣言を省略でき、比較不能を調査の記録として扱える。

結果には必須項目の一致数・既知差分・不一致・比較不能・不足を表示する。
knownDiffsで説明した差分は許容できても、completeMatchはfalseとする。
完全一致は必須項目が存在し全て一致し、他の差分・比較不能もない場合だけ。
成功条件に反する差分をknownDiffsで隠さず、機能未達として記録する。

## 実クライアントでの受け入れ記録

取り込める.mcworldは変換CLI（#77）で作る。

```sh
npm run convert:world -- <配布ZIP|Javaワールド> [--out <出力.mcworld>]   # --out にディレクトリ名を渡すとBEワールドのディレクトリを出す。省略時は入力の隣に作る
```

- 入力ワールドは一時領域へコピーしてから変換し、原本は変更しない。既存の出力・レポートは上書きせずエラーにする
- 必要な資材（JRE・Chunker・版別文法・blocks.json・固定Geyser対応表と表示）がなければエラーにする。`setup:converter` で用意する（[setup.md](setup.md)）。検証環境では `setup:servers`・`setup:mappings`・`setup:grammars` でもよい
- .mcworld はワールド直下（level.dat・db・behavior_packs・world_behavior_packs.json 等）をアーカイブの直下に置く
- 許諾表示（`LICENSE.geyser.txt`・`NOTICE.geyser.txt`・`THIRD_PARTY_NOTICES.md`）をワールド直下と初期化パックに同梱する。`convertWorld()` が対応表を使うときに必ず置き（`packages/converter/src/license-notices.ts`）、CLI も直接呼び出しも同じになる
- レポート（既定は `<出力>.report.json`）は常に `status: "partial"`、`clientVerification: "not-performed"`、`clearConfirmed: false` で、未対応・省略したコマンドの件数、行った処理（`processed`）と検査していない範囲（`limitations`）、警告コード付きの一覧（`warnings`）を載せる。`processed` と `limitations` は固定文ではなく、その変換で行った処理から作る
- 標準出力には結果の要約を JSON で出す。データパックの診断は件数と理由ごとの内訳（`datapacks.diagnostics` の `total` と `reasons`）だけで、全件はレポートにある（#784）
- 作者が読む Markdown（`<出力>.report.md`。`--report x.json` を指定したときは `x.md`）を JSON と並べて出す。概要（入力の DataVersion、変換器のコミット、検査した範囲・していない範囲、要対応・注意・情報の件数）と、「どこが・何が・なぜ・対処・コード」の詳細を載せる。形式と警告コードは [design.md 5.11](design.md#511-変換レポート)

自動検査は `packages/bridge/src/convert-cli.servers.test.ts`。自作の検証ワールドを、ディレクトリと配布 ZIP（`npm run convert:world -- <ZIP>` だけ）の両方で変換し、原本が変わらないこと、上書きを拒否すること、アーカイブの構成、
展開したワールドを設定補助・tickingareaなしでBDSで開きスコア42が復元されることを確かめる。
`JE2BE_ACCEPTANCE_ARTIFACTS=<ディレクトリ>` を付けて実行すると、そのとき作った `fixture.mcworld` とレポートを残す。下表の実クライアント確認にはこれを使う。

### 確認用ファイルの作り方（エージェントが行う）

```sh
JE2BE_ACCEPTANCE_ARTIFACTS=$HOME/je2be-acceptance-$(date +%Y%m%d-%H%M%S) \
  npx vitest run --config vitest.servers.config.ts packages/bridge/src/convert-cli.servers.test.ts
```

20秒ほどで、指定したディレクトリに `fixture.mcworld`、`fixture.report.json`、`fixture.report.md` ができる。既にあるファイルは上書きしないので、毎回新しいディレクトリを指定する。
中身はスーパーフラットのワールドに、スコア `t` の偽プレイヤー `kept`＝42と、未対応コマンド（`data get storage`）のコマンドブロック1つ。操作するギミックは入っていない。
`sha256sum` で成果物のハッシュを、`git rev-parse --short HEAD` で対象コミットを控える。
WSL では Windows のエクスプローラーから `\\wsl$\<ディストリビューション名>\home\<ユーザー>\...` で開ける。

### 人にお願いする操作

1. `fixture.mcworld` をダブルクリックして統合版へ取り込む
2. 取り込んだワールドを開く。#601 以降の出力は実験的機能を使わないため、実験的機能の警告は出ない想定（実クライアントでは未確認。#421 で確かめる）
3. チャットで `/scoreboard objectives setdisplay sidebar t` を入力し、画面右に `kept 42` と出るかを見る
4. `/scoreboard players set kept t 99` を入力する
5. 一時停止メニューから「保存して終了」し、同じワールドを開き直して、右の表示が99のままかを見る（42に戻れば失敗）
6. ワールドの設定の「ビヘイビアーパック」に `Silkport init` だけがあるかを見る

結果と併せて、統合版のバージョン（タイトル画面の右下）と機器を聞く。
Windows の統合版では、コンテンツログが `%APPDATA%\Minecraft Bedrock\logs\ContentLog*.txt`、ワールドが `%APPDATA%\Minecraft Bedrock\Users\<ID>\games\com.mojang\minecraftWorlds\` にあり、WSL から `/mnt/c/...` で読める（2026-11-21 に確認）。
ログやワールドは読むだけにし、調べるときはコピーを使う。

### ボタンで操作する検証用マップ（#86）

`fixture.mcworld` には操作するギミックがない。「ギミックが利用者の起動操作で動く」は、変換シナリオ（`scenarios/convert/`、F1〜F4）をボタンで操作できるようにしたワールドで確かめる。

```sh
JE2BE_ACCEPTANCE_ARTIFACTS=$HOME/je2be-playtest-$(date +%Y%m%d-%H%M%S) \
  npx vitest run --config vitest.servers.config.ts packages/bridge/src/playtest.servers.test.ts
```

5分ほどで、シナリオごとの `<名前>.mcworld` とレポートができる。作り方は `packages/bridge/src/playtest.ts`。

- 元のシナリオで `setblock <位置> minecraft:redstone_block` を置いて起動していた位置に、石のボタンを置く（実行1、実行2）
- それ以外の play のコマンド（防具立ての召喚など）は、準備用のコマンドブロックのチェーン（x=0、z=2〜）とそのボタン（0 -60 1）にまとめる。目的変数を作るシナリオでは、準備でサイドバーに表示する（`#` で始まる名前は出ない）
- 初期スポーンは 0 -60 -3。南を向くと、z=1 の列にボタンが並んで見える
- テストはこのワールドを Java で組み立てて保存し、CLI で .mcworld にする。押す前のボタンが変換後も同じ向きで残っていることと、
  押した後の結果が Java と BE で一致することを比べる。Java で押した結果は元のシナリオの正解データとも比べ、作り替えで意味が変わっていないことを確かめる
- ボタンの押下は、押された状態のボタンを `setblock` で置いて再現する（両版でボタンの隣のインパルスが動くことを実測。付いたブロックの隣まで動くのは BE だけなので、インパルスの間を空ける。[#1437 の実測](findings/05-コマンドの意味の違い/1437-set-button-power.md)）。人が押す操作の確認は統合版で行う
- 準備のチェーンの `summon` は書き換え器が未対応のまま残し、BE でも同じ書き方で動いている。レポートでは未対応として数える
- ボタン操作の4本に加え、変換前に置いたエンティティの再配置（#89）と音・粒子（F5、#90）は下記の専用マップで確認する。

人にお願いする操作。どのワールドも、ワールドの設定で「座標を表示」をオンにしておくと位置がわかりやすい。押すのは準備 → 実行1 → 実行2 の順。

| ワールド（一覧での名前） | ボタン | 押した後に見えるはずのもの |
| --- | --- | --- |
| je2be redstone-block-ops（F1） | 実行1（2 -60 1）、実行2（6 -60 1） | 実行1：10 -60 10 にダイヤモンドブロック、x=11〜13・z=10〜12 に金ブロック、その写しが z=20〜22 に。実行2：6 -59 2（コマンドブロックの上）に鉄ブロック |
| je2be scores-chain（F2・F3） | 準備（0 -60 1）、実行1（2 -60 1）、実行2（6 -60 1） | 準備：サイドバーに kept 42。`/scoreboard players list *` で #a 7、#b -2。実行1：#a 5、#c -10、#after_ok 1。実行2：何も増えない（#after_fail が一覧にない） |
| je2be selectors（F4） | 準備（0 -60 1）、実行1（2 -60 1） | 準備：x=10・12・16・25（z=4）に防具立て。実行1：`/scoreboard players list *` で #count 2。`/tag @e[type=armor_stand] list` で、x=10 が first2・near、x=12 が first2・mid・n、x=16 が box・mid、x=25 が counted・far（どれも probe 付き）。実行1を押すときは x=15〜17・z=3〜5 の範囲に立たない |
| je2be block-predicates（F1・F2） | 準備（0 -60 1）、実行1（2 -60 1） | 準備：25 -60 20 に黒曜石、サイドバーに $b 3、`/scoreboard players list *` で #a 2。実行1：z=22 の列で x=20 がダイヤモンド、21 は何もなし、22 が鉄、23 がエメラルド。z=20 の列で 24 と 26 がガラス（25 は黒曜石のまま）。$b が 5 |

`#` で始まる名前のスコアは統合版のサイドバーに出ない（所有者の確認、2026-11-21）。値は `/scoreboard players list *` で確かめる。

### 音・粒子の検証用マップ（#90）

```sh
JE2BE_ACCEPTANCE_ARTIFACTS="$PWD/servers/acceptance-90" \
  npx vitest run --config vitest.servers.config.ts packages/bridge/src/playtest.servers.test.ts -t 'convert/sound-particles'
```

`sound-particles.mcworld` と `sound-particles.report.json` ができる。再生成時は新しい出力ディレクトリを使う。
統合版へ取り込んだら、南を向いて z=1 の列にある二つのボタンを順に押す。音量を上げ、粒子はボタンのすぐ手前、目の高さを確認する。

| ボタンの座標 | 確認する音・粒子 | 起動を示すブロック |
| --- | --- | --- |
| 2 -60 1 | 経験値オーブを拾ったときの音が聞こえる | 2 -59 2 にダイヤモンドブロック |
| 6 -60 1 | 6.5 -58.5 0.5 に炎の粒子が見える | 6 -59 2 にエメラルドブロック |

ブロックはボタンからコマンドチェーンが動いた目印。音と粒子はそれぞれクライアントで確かめ、#46 の記録に利用したクライアント版と結果を追記する。


### 記録

以下の確認は #46 で行う。サーバー検証だけでM1や製品の完了とはしない。

2026-11-21 の確認：対象コミット `46f6b82`、成果物 `fixture.mcworld`（SHA-256 `bd80e04bf0935a0a92a88022d9018faac5b28590c1619856843451f540a12b94`）、Windows の統合版 1.26.65.1（level.dat の `lastOpenedWithVersion`）。

| 項目 | 状態 | 根拠・結果 |
| --- | --- | --- |
| 自作マップの.mcworldを実クライアントへ取り込む | 成功（2026-11-21） | ダブルクリックで取り込めた（所有者の操作） |
| 初回に偽プレイヤーのスコアが復元される | 成功（2026-11-21） | サイドバーに `kept 42`（所有者の確認）。コンテンツログに `[je2be] initialized 1 scores` が初回の1回だけ出た |
| ギミックが利用者の起動操作で動く | 成功（2026-11-21） | ボタンで操作する検証用マップ4本で、人がボタンを押した結果が上の表のとおり（所有者の確認）。下の「ボタンで操作する検証用マップの確認」 |
| 音が聞こえ、粒子が見える（#90） | 成功（2026-11-21） | 対象コミット `528828a`、`sound-particles.mcworld`（SHA-256 `71ea20c6b5f868d4f4f4a275348d0d2eb1610821872a031c537a794cebe1924d`）の二つのボタン。Windows の統合版（この回の版は記録していない）。所有者がチャットで「確認した」と報告した。個別の観察内容は受け取っていない |
| 値を変えて保存し、ワールドを閉じて再読込する | 成功（2026-11-21） | 99に変えて開き直しても99（所有者の確認）。統合版が保存したワールドのコピーをBDSで開いても `kept`＝99 |
| ブリッジのパックやtickingareaに依存しない | 成功（2026-11-21） | 配布物と統合版が保存したワールドの `world_behavior_packs.json` は `je2be init` だけ。tickingareaなしでプレイヤー周辺で上記が成立 |

ワールドに入った直後に「At least one of your resource or behavior packs failed to load」と出たが、変換の不具合ではなかった。
初期化パックを除いたワールド、実験設定も除いたワールド、統合版で新規に作った何も変えないワールドでも同じ表示が出た（所有者の確認）。コンテンツログにエラーはなかった。
この統合版の環境に由来すると推定する（グローバルリソースなどは未確認）。

ボタンで操作する検証用マップの確認（2026-11-21）：#87 のブランチ（`b6a1b55`）で生成した4本。クライアントは上と同じ Windows の統合版（この回の版は記録していない）。準備 → 実行1 → 実行2 の順に人がボタンを押し、上の表の結果をブロックの見た目、サイドバー、`/scoreboard players list *`、`/tag ... list` で確かめた。4本とも表のとおりだった（所有者の確認）。

| ワールド | SHA-256 | 結果 |
| --- | --- | --- |
| redstone-block-ops.mcworld | `8fd2c0843bbf27fa31e456813bf84a80b7eca7887587d815dc638ba95b4edd5b` | 成功 |
| scores-chain.mcworld | `45523184cf52e652c2bad7cd8948348ac1034be7f3ee0daedb6a7f04d2059871` | 成功 |
| selectors.mcworld | `f123d2cb3c21669b1d32da3609ce86d59b9d2001693d410760701ac93a24c42b` | 成功 |
| block-predicates.mcworld | `563fe16509699c46887f004b682abf7bfa2615a287c6051e97785bb57800f31b` | 成功 |

最初の手順表は `#a` などをサイドバーで確かめるとしていたが、`#` で始まる名前はサイドバーに出なかった。値はコマンドの一覧で確かめ直した。

人の確認は「未実施／成功／失敗」を区別し、実施日・対象コミット・クライアント版・操作・結果・ログや画像を添える。
失敗と手修正は評価記録へ残す（#69）。実クライアントの通し確認がない状態でclearConfirmedをtrueにしない。

### 変換前に置いたエンティティの確認（#89）

`placed-entities.mcworld` は Java 26.3 で配置した3体を CLI で変換した自作マップ。ボタン操作は不要。
生成するときは `npm run setup:grammars -- 26.3` と `npm run build:pack` の後、既存ファイルのない出力先を指定する。

```sh
JE2BE_ACCEPTANCE_ARTIFACTS=/tmp/je2be-89-client \
  npx vitest run --config vitest.servers.config.ts packages/bridge/src/placed-entities.servers.test.ts
```

実クライアントに取り込み、座標表示をオンにして次の3箇所を見る。オペレーターなら `/tp @s 8 -60 7` などで移動できる。

| 場所 | 確認するもの |
| --- | --- |
| 8.5 -60 8.5 | 鉄のヘルメットを装備した透明な防具立て。名前は `Map stand`、タグは `display_stand`、スコアは 7 |
| 12.5 -60 8.5 | ガラス内に村人 `Map guide` が1体。タグは `guide`、スコアは -4。農民の職業を設定する。服の地域差・取引レベル・取引内容は変換レポートに出る |
| 48.5 -60 48.5 | ガラス内に豚 `Map pig` が1体。タグは `pet` |

`/tag @e[tag=je2be_placed] list` と `/scoreboard players list *` でタグとスコアも確認できる。
保存してワールドを閉じ、再度読み込んで各位置の個体数が増えていないことを確かめる。

| 項目 | 状態 | 記録先 |
| --- | --- | --- |
| 所有者による取り込み、3体の外見・位置、保存後の個体数の確認 | 成功（2026-11-21） | 対象コミット `a301dd9`、`placed-entities.mcworld`（SHA-256 `8a161f3c92c165b0f4bccfac415f29e335d7c66180f642298bebc37d2e6b8090`）。Windows の統合版（この回の版は記録していない）。所有者がチャットで「確認した」と報告した。個別の観察内容は受け取っていない |

### 所有者に渡すワールド一式（#1277）

所有者の実クライアント確認（#421 代表マップ、#48 許諾作品、#1096 独自クラフト）に渡す `.mcworld` を、1 つのディレクトリにまとめて作る。
作った後にすべて BDS で起動し、渡すファイルそのものでパックの初期化・`#minecraft:load`・600 tick が止まらないことを確かめる。
観測はプレイヤーなしと、擬似プレイヤー 1 人を初期スポーンに入れた回の 2 回（#1300）。操作の手順を渡したワールドは、もう 1 回起動して操作する（#1520、下の「操作の手順」）。

準備済みの worktree（`npm run setup:servers`・`setup:mappings`・`setup:grammars`・`build:pack` 済み）で、main の定期の全件 CI に成功した最新のコミットを checkout して実行する（調べ方は [workflow.md](workflow.md#ci-の時間予算と実行範囲)、#1343）。

```sh
npm run handoff:worlds -- \
  --map rewind-satellite=<worlds/ にある配布ZIP> \
  --rewrites rewind-satellite=$HOME/.local/share/silkport/rewrites/rewind-satellite/rewrites \
  --actions rewind-satellite=$HOME/.local/share/silkport/actions/rewind-satellite.json
```

- `--map` には[許諾台帳](world-permissions.md)に登録した作品を渡す。例の `rewind-satellite` は「巻き戻しサテライト」（作者 Sukyakura）に付けた仮名。書き直しがなければ `--rewrites` を省く。原本は読むだけで、変更しない
- 調査用の配布マップ（`sample-map/`）は渡さない（#1309）。以前は `map-01`・`map-03` を渡していた
- 出力先は既定で `~/.local/share/silkport/handoff/<日付>-<コミット>/`（リポジトリの外。`--out` で変えられる。既にあればエラー）。未コミットの変更があると末尾に `-dirty` が付く
- 書き直し（Tier3）は、このホストの `~/.local/share/silkport/rewrites/<仮名>/rewrites` にある。作品の本文を含むため、リポジトリに入れない。作り方は [skill](../.claude/skills/tier3-rewrite/SKILL.md)
- 操作の手順（`--actions <仮名>=<JSON>`）は、このホストの `~/.local/share/silkport/actions/<仮名>.json` に置く。作品の座標を含むため、リポジトリの中のファイルはエラーにする。代表マップの手順は自作なので `packages/bridge/src/representative-map/handoff-actions.json` にあり、何も渡さなくても使う
- `--maps-only` を付けると、代表マップと独自クラフトを作らず `--map` の作品だけを確かめる。手順を書いて試すときに使う。所有者に渡す一式には付けない
- 2026-12-23 の実行では約 8 分かかった。実サーバーのロック（`server-tests.lock`）を取るため、ほかの実サーバーテストとは同時に動かない

順に次を行う。

1. `poc/crafting-recipes/converted-world.servers.test.ts` を `JE2BE_ACCEPTANCE_ARTIFACTS=<出力先>` 付きで流す。Java で記録し BDS で照合したのと同じ Java ワールドを、CLI で `crafting-recipes.mcworld` にする（一覧での名前は `je2be crafting recipes`）
2. 代表マップを `representative-map/main.ts --export` で `representative-map.mcworld` にする
3. `--map` の各ワールドを `convert:world` と同じ CLI で `<仮名>.mcworld` にする。`--rewrites` を付けた仮名は書き直しを取り込む
4. すべてのワールドを展開して、`smoke:corpus` と同じ観測（初期化パックに観測を足し、load 後 600 tick）で BDS を起動する。各ワールドを 2 回：プレイヤーなしと、プレイヤーあり（下の「2 つの回」）。手順があるワールドは、続けて操作の回

出力先にできるもの：

| ファイル | 内容 |
| --- | --- |
| `<名前>.mcworld`、`<名前>.mcworld.report.json`・`.report.md` | 渡すワールドと変換レポート。`representative-map.mcworld.java-world/` は変換前の Java ワールド |
| `handoff.md` | ワールドごとの要対応・注意・分類できない警告（`UNCLASSIFIED`）の件数、書き直しの採否、判定（通過／要確認）。2 つの回それぞれの BDS の起動・初期化・load・tick 数、実行を始めた関数の数と割合、達成した進捗の数、`runTick` の所要時間（中央値・95%・最大）、50 ms を超えた tick の数、時間予算の超過、1 回の実行の分岐の最大と上限、失敗行、診断、コンテンツエラー。プレイヤーありの回の持ち物と右クリックの結果。操作ごとの結果 |
| `handoff.json` | 上の詳細（警告コード別の件数、関数ごとの失敗行、持ち物の一覧、右クリックの各回）。`bedrock` がプレイヤーなし、`bedrockPlayer` がプレイヤーあり、`bedrockActions` が操作の回（操作ごとの結果は `player.actions`）。`actions` は渡した手順 |
| `SHA256SUMS` | 各 `.mcworld` の SHA-256 |

判定は、2 つの回とも BDS が起動し、パックが初期化され、load と 600 tick を完走し、`init_failed`・`tick_stopped` がなく、プレイヤーありの回で擬似プレイヤーが入り、書き直しがすべて `adopted` で、変換レポートに `UNCLASSIFIED` が 1 件もない（#1301）とき「通過」。手順があるワールドは、さらに操作の回も同じように load まで進み、すべての操作を行えて、どの操作の後にも `tick_stopped` がないこと（#1520）。手順がないワールドの判定は変わらず、「操作」の列に「操作は未確認」と書く。1 つでも「要確認」なら終了コード 1。
失敗行・コンテンツエラーの件数は判定に使わない（配布マップには BE で動かない行が残るため）。`runTick` の時間、開始した関数の数、右クリックの結果も判定に使わない（実行ごとに揺れる、または配布マップの作りで決まるため）。読んで Issue を切る材料にする。

#### 2 つの回（#1300）

| | プレイヤーなし | プレイヤーあり |
| --- | --- | --- |
| 入るもの | なし（`smoke:corpus` と同じ） | GameTest の擬似プレイヤー 1 人（`je2be_sim`）。`level.dat` の初期スポーン（`SpawnX`・`SpawnZ` は +0.5）に、ワールドの既定のゲームモードで、ワールドの読み込み時に入る |
| ワールドの変更 | 観測のパックを足すだけ | さらに、観測用の写しだけベータ API の実験を有効にし、擬似プレイヤーのパックを足す。渡す `.mcworld` は変えない |
| 確かめること | 初期化・load・tick が止まらないこと。プレイヤーがいなくても動く関数の数、`runTick` の時間 | 上に加え、プレイヤーがいると動き出す関数の数（なしの回との差）、プレイヤーがいるときの `runTick` の時間、観測の終わりの持ち物（「壊せるブロック」の数を含む）、右クリック 1 回で進捗の報酬の関数が始まるか |
| 確かめないこと | プレイヤーの操作で動く仕掛け | 通しプレイ。プレイヤーの移動・視線・クリック以外の操作。実クライアントの表示（UI、粒子、音）。2 人以上のとき |

- 開始した関数：観測の終わりまでに 1 回でも実行を始めた関数（関数タグ・`function`・`schedule`・進捗の報酬・コマンドブロックから）の数を、同梱した関数の数と並べる。関数の中の行がすべて動いたことは意味しない
- `runTick`：tick ごとにランタイムの `runTick` にかかった時間（`Date.now()`、1 ms 単位）。状態の保存（commit）は含まない。BDS 自身の tick の時間ではない。50 ms は BE の 1 tick の長さで、これを超えると体感で遅くなりうる
- 時間予算の超過：1 tick が時間予算（4,000 ms）を超えても保存まで終えた回数（`[je2be] slow tick`）。超えて止まった場合は `tick_stopped`
- 分岐：1 回の実行が数えた分岐の最大。上限（10,000）を超えた行は失敗行の `BUDGET_EXCEEDED` に出る
- 右クリック：観測の後に、ワールドの保存済みエンティティにある `interaction` を、右クリックの進捗（`player_interacted_with_entity`）の条件がそのタグを含むもの → 近い順に並べ、擬似プレイヤーをその位置へ移して 1 回ずつ右クリックする（最大 `--clicks`、既定 10）。報酬の関数が始まったら止める。まず GameTest の `interactWithEntity` を使い、進捗が変わらなければ、ランタイムの `playerInteractWithEntity` の処理（`dispatchEntityInteraction`）へ同じクリックを渡す。GameTest の右クリックはこのイベントを出さない（#490）ため、実クライアントのクリックがランタイムに届くこと自体はこの観測でわからない
- 計測の仕組み（関数の開始・分岐・`runTick` の時間）は観測のパックが入れるフックで、変換して渡すパックではフックが空のまま（`packages/runtime-host/src/probe-hooks.ts`）

#### 操作の手順（#1520）

「通過」は、手順がなければボタンを 1 つも押していない判定である。許諾作品の 2 回目の一式は「通過」だったが、物語の始まりのボタンでランタイムが止まった（[実測](findings/08-性能/1444-permitted-work-1-remeasure.md)）。所有者が最初の数分で行う操作を手順に書き、機械で繰り返す。

```json
{
  "actions": [
    { "do": "move", "to": [1.5, 64, 8.5], "label": "入口" },
    { "do": "press", "at": [1, 64, 7], "ticks": 40, "label": "最初のボタン" },
    { "do": "stand", "at": [7, 64, 8], "hold": 20 },
    { "do": "right_click", "at": [24.5, 64, 16.5] },
    { "do": "wait", "ticks": 100 }
  ]
}
```

| `do` | 項目 | すること |
| --- | --- | --- |
| `move` | `to`、`dimension`（`overworld`・`nether`・`the_end`。省くと今のまま）、`land` | テレポートで移り、行き先のチャンクが読み込まれるのを待つ（最大 200 tick）。`"land": true` なら、10 tick 後に行き先の足場に立っていることを確かめる。足場が仕掛けで動く謎で、1 歩ずつ使う |
| `press` | `at`（ブロックの座標） | ボタンかレバーを GameTest の `interactWithBlock` で右クリックする |
| `stand` | `at`（ブロックの座標）、`hold`（tick） | 感圧板の上へ移って `hold` tick 乗り、元の位置へ戻る。感圧板の処理で別の場所へ移されたときは戻らない |
| `right_click`・`left_click` | `at` | `at` から 1 ブロック以内のいちばん近い `interaction` をクリックする。右クリックは下の「2 つの回」と同じ 2 段階、左クリックは GameTest の `attackEntity` |
| `hold` | `item`（統合版の ID） | ホットバーにあるそのアイテムを手に持つ |
| `break` | `at`（ブロックの座標） | 手に持ったもので、ブロックがなくなるまで叩く（GameTest の `breakBlock`。最大 100 tick）。アドベンチャーでは「壊せるブロック」に従う |
| `jump` | なし | その場で跳ぶ |
| `expect` | `storage`・`key`・`value`、または `at`・`block`（統合版の ID） | 何もせずに判定する。storage の直下のキーの値（数値か文字列）か、ブロックの種類が、`ticks` のうちに一致しなければ「行えなかった」にする。謎が解けたことを、作品自身の進行の値やゲートのブロックで確かめる（#1595） |
| `wait` | `ticks` | 待つ |

- どの操作にも `label`（結果に出す 1 行の説明）と `ticks`（操作の後に見る tick。省くと 20）を書ける。`schedule` で後から動く処理は、`ticks` を延ばすか `wait` を足さないと次の操作の行に入る
- 操作の回は、プレイヤーありの回とは別に、新しい写しで起動する。右クリックの観測で変わったワールドから始めないため。load 後 100 tick（`--ticks` のほうが短ければその tick）待ってから始める
- `handoff.md` の「操作」に、操作ごとに、行えたか、ランタイムが止まったか、`runTick` の最大、時間予算の超過、新しく始まった関数の数、新しい失敗行を出す。止まったら、その先の操作は「未実行」
- `runTick` の最大は、コマンドブロックやクリックから tick の外で直接始まった関数の時間を含まない。それが上限を超えて止まると、最大は小さいまま「止まった」になる。止まった理由（関数名と行を含む）は `handoff.json` の `stopReason` にある
- 行えなかった操作（ボタンがない、7 ブロックより遠い、感圧板が沈まないなど）があれば「要確認」にする。その先を確かめたことにならないため。手順か変換のどちらが悪いかは、`handoff.json` の `position`（操作の後のプレイヤーの位置）などから調べる
- 「操作」の表は手順の座標を含む。許諾作品のものは Issue・PR に貼らず、一覧の「操作」の列（「11 件とも停止なし」など）だけを書く
- 手順は 1,000 件まで。許諾作品の手順は `label` に謎の番号を入れておくと、どこまで解けたかを数えられる
- 確かめないこと：操作の結果が Java と同じか、歩いて行けるか（`land` は足場があることだけで、跳んで届くかは見ない）、フォームへの応答（擬似プレイヤーは答えられない）
- ボタン操作の検証（`packages/bridge/src/playtest.ts`）の操作は、押された状態のボタンを `setblock` で置く形で、プレイヤーも感圧板もクリックも表せないため、使い回していない

所有者は Windows のエクスプローラーで `\\wsl$\<ディストリビューション名>\home\<ユーザー>\.local\share\silkport\handoff\<日付>-<コミット>\` を開き、`.mcworld` をダブルクリックして取り込む（上の「確認用ファイルの作り方」と同じ経路）。
エージェントは Windows 側（ダウンロードフォルダなど）へコピーしない。場所・コミット・`handoff.md` の結果を、代表マップは #421、許諾作品は #48、独自クラフトは #1096 にコメントする。
確認項目も、同じ Issue にワールドごと・遊ぶ順でまとめる。

### 代表マップの通しプレイ（#421）

段階1の代表マップ（全9区画、[representative-map.md](representative-map.md)）を実クライアントで最初から最後まで遊ぶ。
BDS の自動照合（`full.servers.test.ts`）と同じ初期 Java ワールドを、変換 CLI と同じ手順で `.mcworld` にする。

#### 確認用ファイルの作り方（エージェントが行う）

準備済みの worktree（`npm run setup:servers`・`setup:mappings`・`setup:grammars`・`build:pack` 済み）で、既存ファイルのない出力先を指定する。

```sh
node packages/bridge/src/representative-map/main.ts --export $HOME/je2be-421-$(date +%Y%m%d-%H%M%S).mcworld
```

30秒ほどで次ができる（2026-12-08 実測）。Java の記録と BDS の照合は走らせない。

- `<出力>.mcworld`：取り込むワールド。一覧での名前は `je2be representative map`
- `<出力>.mcworld.report.json` / `.report.md`：変換レポート
- `<出力>.mcworld.java-world/`：変換前の初期 Java ワールド（Java 版で比べるとき用）

標準出力に警告コード別の件数と `UNCLASSIFIED` の件数を出す。`UNCLASSIFIED` が1件でもあれば終了コード1にする（変換レポートの規則を足す）。
`sha256sum` で `.mcworld` のハッシュを、`git rev-parse --short HEAD` で対象コミットを控える。`.mcworld` はリポジトリに入れない。

マップの初期設定で `gamerule spawn_mobs false`・`advance_time false`・`time set noon` を入れる（`run.ts` の `mapRules`、#806）。
変換後のワールドを BDS で開くと `domobspawning = false`・`dodaylightcycle = false` で、100 tick 待っても時刻は変わらない（`export.servers.test.ts`）。
敵対モブは湧かない。時刻は Java の正午ではなく、BE の 9〜10（日の出直後）で止まる。Java 26.3 の時刻（`world_clocks.dat`）は Chunker で移らないため（同テストの記録）。時刻の移行は #654。

#### 人にお願いする操作

開始前：

1. `.mcworld` をダブルクリックして取り込み、ワールドの設定で「座標を表示」をオンにする
2. ゲームモードがサバイバルであることを確かめる（区画5でアドベンチャー→サバイバルに切り替わる。区画6のリンゴはサバイバルで食べる）。違えば `/gamemode survival`
3. 難易度がピースフルなら「イージー」にする。ピースフルでは満腹度が自然に回復し、区画6のリンゴを食べられないと推定する（未確認）。難易度の移行は #654
4. 入った直後の位置は 1 -57 8（区画1の入口）。実験的機能の警告が出るかも記録する

各区画の操作と、見えるはずのもの。段階は `/scoreboard players list stage` の `repr_stage` で確かめられる。

| 区画 | 場所 | 操作 | 見えるはずのもの |
| --- | --- | --- | --- |
| 1 ブロックの仕掛け | 入口から東へ6部屋（x 0〜55、z 2〜14） | 各部屋のボタン（ledger）を押し、出た看板と書見台の本を読み、指定のレバーだけを上げる。橋を渡って感圧板を踏む | 看板の文字と本のページが読める。誤ったレバーでは道が開かない。正解で橋が出て、床に模様が複製され、次の通路が開く。最後の通路で `repr_stage` 1 |
| 2 進行管理 | 区画1の出口から南へ4つの継電室（x 54〜62） | 看板のヒントから Send 3 を選ぶ。誤入力・Cancel も試す | 赤のランプが誤入力、黄が予約中、青が取消、緑が開通。予約の期限後に扉が1回だけ開く。最後の扉で `repr_stage` 2 |
| 3 コマンドブロックの回路 | 区画2の出口から西へ6室（z 54〜63） | 各室で Arm target → Clear target、レバーを上げて下げ、比較器の入力2つのうち点灯する方を選ぶ | 正しいランプで常時実行のリピートが出口を開く。最後の出口に金ブロック、`repr_stage` 3 |
| 4 エンティティ | 区画3の出口から北へ3室（x 0〜10） | 各室で Prepare → Route → Inspect → Clear。樽から鍵を取り、白い台に正しい個数を1スタックで落とす | 防具立てが移り、Clear 後は対照の1体だけ残って床の目印が青。正しい鍵で扉が開き、床の目印が水色。最後の出口で金ブロック、`repr_stage` 4 |
| 5 プレイヤーへの作用 | 区画4の北の出口から東へ3ステーション（x 24〜52） | 各室で Receive equipment → Use key → Restore mode を押し、チャットで `/je2be:trigger repr_ready set 1`（Java の `/trigger` の代わり）。手順は Instructions、やり直しは Reset station | 名前・説明付きの鉄の剣、鍵が1個減る、スピードの付与と解除、アドベンチャー→サバイバル。扉が開き、最後に出口の床が金ブロック、`repr_stage` 5。タイトル・チャット・サイドバーの見え方も記録する |
| 6 進捗 | 区画5の出口から西（x 12〜22、z 30〜50） | 左の看板の順に Grant（13 -57 31）→ Revoke（16 -57 31）→ Grant。樽（17 -57 33）のエメラルドを取る。矢を持って弓を引く。緑の床（20 -58 40 のエメラルドブロック）に立つ。Hunger（19 -57 31）を押してからリンゴを食べる。緑の羊毛（14 -58 36）の上の透明な対象を右クリック、左クリック。赤の羊毛の上は対照 | 全部そろうと北の扉（17 -57 30）が開き、17 -58 31 が金ブロック、`repr_stage` 6。リンゴと矢は樽に4個ずつ。**右クリックで `/scoreboard players list interaction` の `repr_adv` が1になるか**（GameTest では確かめられない。#529・#732） |
| 7 クリックUI | 区画6の扉の先（x 12〜22、z 18〜28） | Show choices（20 -57 26）を押し、出た選択肢から [Open chat route] を選ぶ。看板（14 -57 24）を右クリック。もう一度メニューから [Run relay function] を選ぶ | Java のチャットの選択肢は BE ではフォームに出る（#416、実クライアントの描画は #590）。3つそろうと出口（15 -57 20）が開き 15 -58 19 が金ブロック、`repr_stage` 7。金ブロックの先から北へ抜け、区画8に入る |

| 8 データと容器 | 区画7から北へ出て東（x 12〜29、z 15〜17） | Forge key（16 -57 16）を押し、チェスト（18 -57 15）を開く。水色の床（24 -58 16）の上の対象を右クリックする。Relay shears を持ったまま、ホットバー2番の Relay handle を選ぶ | チェストに鍵が入り、最初の扉と表示「Key ready」が切り替わる。**通常クライアントで右クリックが届き、道具の名前・説明と表示の文字が読めるか**を記録する。別スロットでは出口が閉じており、選び直すと `repr_stage` 8 になる |
| 9 報酬と規則 | 区画8の出口から東（x 30〜52、z 15〜17） | Claim supplies（32 -57 16）を押し、ラピスラズリを残し金のリンゴを食べる。黄緑の床を渡り、ニワトリを倒す。Test exit（48 -57 16）、Enable keep inventory（46 -57 16）、Test exit の順に押す | 手持ちにラピスラズリ1個と金のリンゴ1個、チェストに鉄インゴット2個。ルールを有効にすると扉が開き、出口の先が金ブロックになって `repr_stage` 9。実クライアントで食べる操作と最終出口まで通れることを記録する |

保存と再読み込み：

- 区画2を終えた所で「保存して終了」し、開き直す。`repr_stage` 2、開いた扉、区画1の通路が残り、区画3の入口へ進める
- 区画6の途中（Grant → Revoke → Grant の後）で同じく開き直す。報酬が二重に増えず、残りの操作で出口が開く
- 最後にもう一度開き直し、`repr_stage` 9 と最後の金ブロックが残る

既知の差分（失敗として記録しないが、見えたものは書く）：

- 区画4の `text_display` 3体は表示されない（Java ワールドに初期配置した表示エンティティの再配置は #640）。進む先は通路のブロックでわかる
- 時刻は日の出直後で止まる（上記、#654）
- Java の `/trigger` は BE では `/je2be:trigger`（変換レポートの `SCORE_TRIGGER_INPUT`）

#### 記録

結果は #421 にコメントする。統合版のバージョンと機器、対象コミット、`.mcworld` の SHA-256、区画ごとの成功・失敗、詰まった所、見た目や操作で気になった所、
`%APPDATA%\Minecraft Bedrock\logs\ContentLog*.txt` のエラーを添える。区画6・8の右クリック、区画7のフォーム、区画8の文字表示は個別に結果を書く。

### クリックのメニュー（#910）

通しプレイで、チャットのクリックを使うメニューがあるマップを試すときに確かめる。サーバーテストはフォームの応答を注入しているため、次は実クライアントでしかわからない。

| 操作 | 見えるはずのもの | 結果 |
| --- | --- | --- |
| 値を増減するメニュー（`< 3 >` の形）を開く | チャットに値が出て、フォームに「<」「>」の2つが出る。どちらを押すか、チャットを見なくてもわかるかを記録する | 未確認 |
| 「>」を続けて選ぶ | 選ぶたびに値が変わり、フォームが開き直す。上限では「<」だけになる | 未確認 |
| 選択肢付きの行が何行も並ぶメニューを開く（#1392） | フォームは1つで、全部の行の選択肢が「見出し: ラベル」の形で行の順に並ぶ。選択肢が多いとき、最後までスクロールして選べるかを記録する | 未確認 |
| `open_url` の文を出す | チャットに URL が文字で出る。押してもブラウザーは開かない | 未確認 |
