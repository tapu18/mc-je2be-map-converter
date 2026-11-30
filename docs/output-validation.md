# 生成物の検証範囲（#68）

変換器が出すワールドを、検証ブリッジが設定を補わずに起動して確かめる。
通常の調査用ワールドの補助設定と、製品の出力に必要な設定を区別する。

## 設定と補助の区分

| 対象 | 区分・扱い |
| --- | --- |
| 生成した初期化パックとその有効化参照 | 変換器の出力。Javaの偽プレイヤーのスコアを初回に再注入する |
| Beta APIs、cheatsEnabled、commandsEnabled、commandblocksenabled | 変換器の出力。現在の生成パックは固定のbeta APIに依存し、移植したCBの実行も必要。既存の他の実験設定は保持して必要なものを足す |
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
- Beta APIsの設定を欠いたワールドでは起動準備が失敗し、BDSログに依存APIの実験が無効と出る。

初期測定では、従来の生成物にはBeta APIsがなく、設定を補わずに起動すると初期化パックも観測パックも
依存APIエラーで読み込まれなかった（2026-11-17）。これを変換器の出力設定で修正した。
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
npm run convert:world -- <Javaワールド> --out <出力.mcworld>   # ディレクトリ名を渡すとBEワールドのディレクトリを出す
```

- 入力ワールドは一時領域へコピーしてから変換し、原本は変更しない。既存の出力・レポートは上書きせずエラーにする
- 必要な資材（JRE・Chunker・版別文法・blocks.json・固定Geyser対応表と表示）がなければエラーにする。`setup:servers`・`setup:mappings`・`setup:grammars` を実行する
- .mcworld はワールド直下（level.dat・db・behavior_packs・world_behavior_packs.json 等）をアーカイブの直下に置く
- Geyser の出典・MIT表示（`LICENSE.geyser.txt`・`NOTICE.geyser.txt`）をワールド直下と初期化パックに同梱する
- レポート（既定は `<出力>.report.json`）は常に `status: "partial"`、`clientVerification: "not-performed"`、`clearConfirmed: false` で、未対応・省略したコマンドの件数、行った処理（`processed`）と検査していない範囲（`limitations`）、警告コード付きの一覧（`warnings`）を載せる。`processed` と `limitations` は固定文ではなく、その変換で行った処理から作る
- 作者が読む Markdown（`<出力>.report.md`。`--report x.json` を指定したときは `x.md`）を JSON と並べて出す。概要（入力の DataVersion、変換器のコミット、検査した範囲・していない範囲、要対応・注意・情報の件数）と、「どこが・何が・なぜ・対処・コード」の詳細を載せる。形式と警告コードは [design.md 5.11](design.md#511-変換レポート)

自動検査は `packages/bridge/src/convert-cli.servers.test.ts`。自作の検証ワールドをCLIで変換し、原本が変わらないこと、上書きを拒否すること、アーカイブの構成、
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
2. 取り込んだワールドを開く。実験的機能（Beta APIs）の警告は想定どおり
3. チャットで `/scoreboard objectives setdisplay sidebar t` を入力し、画面右に `kept 42` と出るかを見る
4. `/scoreboard players set kept t 99` を入力する
5. 一時停止メニューから「保存して終了」し、同じワールドを開き直して、右の表示が99のままかを見る（42に戻れば失敗）
6. ワールドの設定の「ビヘイビアーパック」に `je2be init` だけがあるかを見る

結果と併せて、統合版のバージョン（タイトル画面の右下）と機器を聞く。
Windows の統合版では、コンテンツログが `%APPDATA%\Minecraft Bedrock\logs\ContentLog*.txt`、ワールドが `%APPDATA%\Minecraft Bedrock\Users\<ID>\games\com.mojang\minecraftWorlds\` にあり、WSL から `/mnt/c/...` で読める（2026-11-21 に確認）。
ログやワールドは読むだけにし、調べるときはコピーを使う。

### M2 のデータパック検証用マップ（#376）

自作シナリオの扉（#361）、依頼板（#374）、金庫（#375）を変換する。Java 26.3 の文法とビルド済みのパックを用意し、既存ファイルのない出力先を指定する。

```sh
npm run setup:grammars -- 26.3
npm run build:pack
JE2BE_ACCEPTANCE_ARTIFACTS="$PWD/servers/acceptance-376" \
  npx vitest run --config vitest.servers.config.ts \
  packages/bridge/src/datapack-maps.servers.test.ts packages/bridge/src/playtest.servers.test.ts \
  -t 'gimmick-(door|quest|vault)'
```

出力先に各マップの `.mcworld` と変換レポート（`.report.json`、`.report.md`）ができる。
テストは Java と BDS でスコアを観測する。扉と依頼板では、一定時間後と保存再起動後の値を Java と照合する。金庫では、BDS で押下後に保存し、再起動後も値が保たれることを確かめる。金庫の BDS テストでは人がいなくてもコマンドブロックが動くよう tickingarea を使う。

各 `.mcworld` を統合版に取り込んで開く。Beta APIs の警告は想定どおり。数秒待ってチャットで `/scoreboard players list *` を実行する。扉と依頼板の動きはスコアで確認する。金庫は座標表示をオンにし、南側の z=1 の列で準備ボタン（0 -58 1）、実行ボタン（6 -58 1）を各1回押す。スコアを記録して「保存して終了」し、同じワールドを開き直して数秒後にもう一度確認する。再読み込み時は金庫のボタンを押さない。

| ワールド | 初回に確認するスコア | 保存して一度開き直した後 |
| --- | --- | --- |
| `je2be gimmick-door` | `door` の `#loaded=1`、`#phase=2`、`#delay=2`、`#pulses=2` | `#phase=2`、`#pulses=3`（load が再実行され、既存値に1回分を加算） |
| `je2be gimmick-quest` | `quest` の `#done=1`、`#total=10`、`#wood=2`、`#stone=3`、`#iron=5` | `#done=1`、`#total=10`、`#wood=4`、`#stone=6`、`#iron=10`（個別報酬は累積） |
| `je2be gimmick-vault` | `vault` の `#pressed=1`、`#opened=2`、`#openedWith=7`、`#acks=1`、`#ackCode=7`。 `lamp` の `#head=1`、`#native=1` | 同じ値が保たれる |

既知差分は、扉の schedule の発火順（#440）、依頼板の `#bonus` が付かないこと（#465）、金庫の `lamp.#code` と `vault.#stateOpen` が付かず `vault.#ackChain=1` になること（#375、#467、#468）。扉の `#timer` と `#after`、依頼板の `#timer` は毎 tick 変化する。

取り込み・操作・再読み込みそれぞれの結果、統合版の版と機器、上表との差や警告を #376 に記録する。問題があればワールド名と再現手順を添える。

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
- ボタンの押下は、押された状態のボタンを `setblock` で置いて再現する（両版で隣のインパルスが動くことを実測。`docs/findings.md`）。人が押す操作の確認は統合版で行う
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
