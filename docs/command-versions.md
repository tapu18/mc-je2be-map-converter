# 版別のコマンド文法（#58・#70）

Java サーバーの固定版とは別に、対象の安定リリースのサーバーから `commands.json` を生成する。
BDS や `tools/servers.json` の版を切り替えるものではない。

## 生成と選択

```sh
npm run setup:servers
npm run setup:grammars
# 一部の版だけ必要な場合
npm run setup:grammars -- 1.20.6 1.21.4
```

取得元と SHA-1 は `tools/java-grammars.json`、現行版は `tools/servers.json` に固定する。
アーカイブは `JE2BE_GRAMMAR_CACHE` または `~/.cache/je2be-grammars` へ保存し、取得後も
キャッシュ利用時も SHA-1 を照合する。実行する Java は [setup.md](setup.md#java-の選び方) の順に選ぶ（`setup:servers` が用意する JRE があればそれを使う）。
出力は git 管理外の `servers/grammars/<版>/`：

- `server/`: 当該版のサーバーと、実機検証専用のワールド・ログ
- `generated/reports/commands.json`: 当該サーバーのデータ生成器が出す文法
- `grammar.json`: DataVersion・パック形式・テキスト形式・元サーバーの取得元とハッシュ・文法の SHA-256

サーバー配布物中の `version.json` から DataVersion とパック形式を読む。数値を版名から推測しない。
カタログにも同じ値を固定し、生成時に一致を確かめる。
データ生成器の出力とサーバーの作業先は別ディレクトリにする。
ゲーム由来の文法やサーバー本体をリポジトリには含めない。

| 生成・検証するリリース | DataVersion | データパック形式 | テキスト |
| --- | ---: | ---: | --- |
| 1.20.3 | 3698 | 26 | JSON |
| 1.20.4 | 3700 | 26 | JSON |
| 1.20.5 | 3837 | 41 | JSON |
| 1.20.6 | 3839 | 41 | JSON |
| 1.21 | 3953 | 48 | JSON |
| 1.21.1 | 3955 | 48 | JSON |
| 1.21.2 | 4080 | 57 | JSON |
| 1.21.3 | 4082 | 57 | JSON |
| 1.21.4 | 4189 | 61 | JSON |
| 1.21.5 | 4325 | 71 | SNBT |
| 1.21.6 | 4435 | 80 | SNBT |
| 1.21.7 | 4438 | 81 | SNBT |
| 1.21.8 | 4440 | 81 | SNBT |
| 1.21.9 | 4554 | 88 | SNBT |
| 1.21.10 | 4556 | 88 | SNBT |
| 1.21.11 | 4671 | 94.1 | SNBT |
| 26.1 | 4786 | 101.1 | SNBT |
| 26.2 | 4903 | 107.1 | SNBT |
| 26.3 | 5023 | 121 | SNBT |

`@je2be/converter` の `loadJavaGrammars()` / `loadGrammarTree()` で生成済みの文法を読み、
`@je2be/core` の `selectCommandGrammar()` に渡す。

1. ワールドの DataVersion があれば、**その版に一致する文法だけ**を選ぶ。
2. DataVersion がない単体パックは `pack_format` で選ぶ。同じ形式に複数の文法があれば、
   文法の SHA-256 とテキスト形式が一致する場合だけ共通の代表を選ぶ。
3. 文法が未生成・版が不明・異なる文法で曖昧な場合は、`unavailable` / `ambiguous` を返す。
   近い版や最新版に黙って置き換えない。変換の案内（`missingGrammarGuidance`）は、`tools/java-grammars.json` と `tools/servers.json` に固定した
   DataVersion・パック形式と突き合わせ、対応済みだが未導入の版には `setup:converter` の実行を、対象外の版には対象範囲を示す（#944）。

DataVersion とパック形式の両方がある場合はワールドの DataVersion を優先する。
古い形式を宣言したパックを新しいワールドで使うこともあるため、数値が一致しないだけでは拒否しない。
Java 26.3 / 1.21 / 1.20.6 の実サーバーでは、広い `min_format`/`max_format` や古い `pack_format` を宣言したパックも、ワールドの版の関数ディレクトリ名と文法で読み込まれた（#629、`docs/findings/09-コマンドの文法-Java-26-3/629-pack-format-world-version.md`）。`collectDatapacks` もワールドの DataVersion で全パックの文法を選ぶ。
1.20.4 の文法は #191 で正式カタログに登録した。調査時の生成結果は `docs/research-1204.md`。現在は 1.20.3 / 1.20.4 / 1.20.5 / 1.20.6、1.21〜1.21.11 の全安定リリース、および 26.1 / 26.2 / 26.3 を固定している。
1.20.3 は #1665 で加えた。コマンドの文法・ブロックと状態・レジストリの ID は 1.20.4 と一致する（[実測](findings/12-安定リリースの版別文法の拡充-70/1665-java-1-20-3.md)）。DataVersion のないパック形式 26 の単体パックでは、文法が同じなので 1.20.4 を代表に選ぶ。

1.20・1.20.1・1.20.2 は、テストと調査だけで使う版として `tools/java-grammars.json` の `testOnlyVersions` に置く。`npm run setup:grammars -- 1.20.1` のように版を明示したときと、テストの `testableJavaSources()`・シナリオの `java.version` で使える。変換では文法の候補に入らず、「対象外の版」と案内する。関数の戻り値などの版差に対応した後で公開する（#1670）。

上表以外の修正版、プレリリース、スナップショットは対象外。
追加する場合は、公式の取得元・ハッシュ・関数ディレクトリ名を固定して同じ実機比較を行う。
同じパック形式を共有する26・41・48・57・81・88では、今回生成した各版の文法のSHA-256は一致した。
これは今回の固定版での結果であり、同じパック形式なら常に文法が同じという前提にはしない。

## 1.20.4 → 1.20.5 の正規化（#308）

1.20.4 以前の文法では `id{NBT}` を読み、カスタム NBT をアイテム引数では `custom_data={...}`、
アイテム述語では部分一致の `custom_data~{...}` に変える。整数の `CustomModelData` は
`minecraft:custom_model_data` に移し、述語は整数の一致を照合する。1.21.4 の境界では
この整数を `floats` の先頭の値に変える。精度を失う整数や、述語が別の整数にも一致する
丸めは診断する。ブロック・エンティティの既知の
アイテム位置からカスタムフィールドを読む NBT パスは、`tag.<field>` から
`components."minecraft:custom_data".<field>` に変わる。コマンド storage のパスはそのまま使う。
書き込みのパスも同じ形に直し、`tag.display.Name`・`tag.display.Lore` は `components` の
`minecraft:custom_name`・`minecraft:lore` にする（#1418、範囲は
[アイテム](compatibility/items-and-text.md#旧アイテム-tag-への書き込み)）。
JSON テキストの `show_item` は、文字列と真偽値の型を保持できるカスタムデータを
`contents.tag` から `contents.components` に移す。

`HideFlags` など個別の変換を要するキー、`tag` 全体の参照・書き込み、
変換できないフィルタ、型を保持できないホバーは、元の引数位置を付けて診断する。

`particle` の空白区切りのオプション（`dust 1 0 0 1` など）は 1.20.4 以前の文法でだけ読み、1.20.5 のオプションの形に直す（#1158、[実測](findings/09-コマンドの文法-Java-26-3/1158-particle-options-1204.md)）。
`item` の旧 NBT を変換できなければそのまま残し、行や関数は落とさない。BE での粒子の描画は #135・#147・#188、旧 effect は #181 で扱う。

## ワールドのコマンド書き換え（#72）

`convertWorld` の `rewrite` オプションはワールドの DataVersion を使って文法を選ぶ。
変換だけなら [`setup:converter`](setup.md) が固定版（現在は26.3）と指定した旧版の文法・ブロックの既定状態を生成する。
検証環境では `npm run setup:grammars -- <対象版>` で生成する。
対象の文法がない場合は、各コマンドブロックを `unsupported` としてレポートに残す。
ブロック・アイテム・サウンド・パーティクルの BE 対応には固定 Geyser 表を使う。

### `--commands` と `--blocks` の明示（#843）

`convert:world` に `--commands <commands.json>`・`--blocks <blocks.json>` を付けると、ワールドの版による自動選択より優先し、
コマンドブロックと全データパックの両方に使う。片方だけなら、もう片方は自動選択のまま。規則は `packages/converter/src/world-grammar.ts` にまとめる。

| 資材 | 省略時 | 明示時 |
| --- | --- | --- |
| 文法 | ワールドの DataVersion と同じ版 | 指定したファイル |
| ブロックの既定状態（マクロのブロック表を含む） | 固定版は `servers/reports-<版>/`、旧版は `servers/grammars/<版>/` の `blocks.json` | 指定したファイル |

`commands.json` には版の情報がない。正規化・関数ディレクトリ名に使う版は、ワールドの DataVersion と同じ版、
内容のハッシュが一致する生成済みの文法、（DataVersion がないワールドに限り）固定版の順に決める。
どれにも当たらなければ推測せず、変換の前にエラーにする。パックの overlay の選択には、これまでどおり生成済みの版別文法が要る。

`extract` も `--blocks` を省くと対象版の `blocks.json` を使う。手元になければ警告を出して固定版で代用する。

## コーパスでの利用

```sh
python3 -I scripts/dump_commands.py sample-map > /tmp/commands.jsonl
node tools/parse-corpus.ts /tmp/commands.jsonl
node tools/parse-corpus.ts /tmp/commands.jsonl --java
```

`parse-corpus.ts` は行ごとの版で文法を選ぶ。`文法なし` の行は構文エラーとは別に数え、
パース成功率の母数からも分ける。`--java` は、選んだ文法のサーバーへ同じコマンドを渡す。
重複は「版とコマンドの組」で除き、版が違う同一文字列を混同しない。
データパック内の定義はこの集計では読み込まないため、参照不足と値の検証による差は残る。
パックを含む追加検証は `docs/command-validation.md` を参照。

`--commands <commands.json>` は手動指定の調査用として残す。この場合は指定者が版を判断する。
ファイルだけでは実行する Java 版を確定できないため、`--commands` と `--java` は併用しない。
集計以外の失敗コマンド・診断の詳細は公開しない。

## 実測した境目と書き換え候補

根拠は `packages/bridge/src/versioned-grammar.servers.test.ts`。次の形式を各リリースの
`checkJavaSyntax` と、その版の文法を使うパーサで比較する。

| 形式 | 1.20.5〜1.21.4 | 1.21.5〜1.21.8 | 1.21.9 / 1.21.10 | 1.21.11 / 26.1〜26.3 |
| --- | --- | --- | --- | --- |
| `tellraw @a {"text":"x"}` | 受理 | 受理 | 受理 | 受理 |
| `tellraw @a {text:'x'}`・`{text:"x",bold:1b}` | 拒否 | 受理 | 受理 | 受理 |
| JSON のスラッシュのエスケープを含むテキスト | 受理 | 拒否 | 拒否 | 拒否 |
| `gamerule keepInventory true` | 受理 | 受理 | 受理 | 拒否 |
| `gamerule keep_inventory true` | 拒否 | 拒否 | 拒否 | 受理 |
| `setworldspawn 0 64 0 ~15` | 受理 | 受理 | 拒否 | 拒否 |
| `setworldspawn 0 64 0 90 0` | 拒否 | 拒否 | 受理 | 受理 |

ブロック `minecraft:chain` は 1.21.9 で `minecraft:iron_chain` に改名された（1.20.4〜26.3 の各版でデータ生成した `blocks.json` で確認。
状態は両方とも `axis`・`waterlogged`）。1.20.4 にあって 26.3 にないブロックはこれだけ。変換器は旧版のコマンドのブロック引数を
新しい名前に直して読む（`normalize-1-21-9.ts`、#1379）。省いた状態の既定値は、ワールドの版の `blocks.json` にある元の名前の行を
新しい名前でも引いて補う（`block-defaults.ts`、#1499）。
アイテムの `minecraft:chain` も同じ版で `minecraft:iron_chain` に改名された（1.20.4〜26.3 の各版でデータ生成した `registries.json` で確認）。
アイテムの引数（`give`・`clear`・`if items` など）は同じ境界で、ブロックタグの JSON はワールドの版のレジストリで解決した後に、
新しい名前へ直す（`block-tags.ts`、#1401）。コマンドの NBT の中のアイテム ID は直していない（#1461）。

ブロックとアイテムの `minecraft:grass` は 1.20.3 で `minecraft:short_grass` に改名された（#1667、#1669）。データパックの JSON は、
改名の表（`renamed-ids.ts` の `currentId`）で、ファイルを書いた版より後の改名だけを直して読む（#1680）。`grass` は 1.20.2 以前、`chain` は 1.21.8 以前。
対象は predicate と進捗のアイテム・ブロック（`nbt` の中のスタックの ID を含む）、ルートテーブルの項目と `can_break`・`can_place_on`
（1.20.4 以前の `set_nbt` の `CanDestroy`・`CanPlaceOn`）、レシピの材料と結果、ブロックタグ。改名後の版の JSON にある古い名前は、
Java が読み込まないため直さない。作品が自分で決めた `custom_data` の値も直さない。
コマンドの `grass` は 1.20.2 → 1.20.3 の境界（`normalize-1-20-3.ts`）で直す（#1667）。対象は、ブロック・アイテム・アイテム述語・粒子の引数と、
`summon`・`data`・`setblock`・`fill`・`nbt=`・`if data`・`if block` の NBT のうち Java が読む位置（スタックの `id`、`BlockState` などの `Name`、
`CanPlaceOn`・`CanDestroy`、入れ子の `BlockEntityTag`・`EntityTag`・`Passengers`）。保存されたエンティティも同じ規則で直す（`placed-entities.ts`）。
marker の `data`、アイテムの独自のキー、storage は作品のデータなので直さない。
頭蓋骨類の `powered` と `barrier` の `waterlogged` は 1.20.2 で増えた。1.20・1.20.1 の `blocks.json` にはないので、`false` を補う（`block-defaults.ts`）。

エンティティの NBT の中のブロック名は、変換が読む落下ブロックの `BlockState` とブロック表示の `block_state` を直す。対象は
`summon`・`data merge|modify entity` が書く値と、`nbt=`・`if data entity` の条件（`normalize1_21_9NbtChain`）、保存されたブロック表示
（`placed-entities.ts`）（#1545）。storage に入れた値は、作品のデータなので直さない。

エフェクトの NBT は 1.20.2 で、数値の `Id` から名前の `id` に、キーも小文字に変わった（[実測](findings/23-Java-版別シナリオの記録-216/1668-effect-nbt.md)、#1668）。
1.20.1 → 1.20.2 の境界（`normalize-1-20-2.ts`）で、`summon`・`data`・`setblock`・`nbt=`・`if data`・アイテムの `tag` の
`ActiveEffects`・`Effects`・`CustomPotionEffects`・`EffectId`・`Primary`・`Secondary` を新しい形にする。predicate の `nbt`、ルートテーブルの `set_nbt`、
保存されたエンティティとコンテナのアイテムも同じ規則で直す。1.20.1 で成り立たない条件（`{Id:1b}` など）は、成り立たない形に直す。
効果の値をそのまま読み書きするパス（`data get entity @s ActiveEffects` など）は、数値の `Id` を保てないため報告する。storage と marker の `data` は直さない。
雲の `effects`・`Potion`・`Color` は、1.20.4 → 1.20.5 の境界で `potion_contents` にする。
1.20.1 以前の `.mcfunction` は、行末の `\` をつながず、`$` の行をマクロとして読まない（`readFunctionLines`、`compileFunction`）。

1.20.2 までの Java は JSON テキストを寛容に読む（[実測](findings/23-Java-版別シナリオの記録-216/1667-lenient-text.md)、#1667）。知らない色・クリック・ホバーは
なかったものにし、真偽値の欄は `true` という文字だけを真とし（`"true"` は真、`1` は偽）、数値と真偽値は書かれたままの文字にする。
1.20.3 からはその多くを拒否する。`lenient-text.ts` が 1.20.2 の読み方の結果を、後の版も同じに読む JSON に直す。
コマンドの引数はパーサが版を見て、NBT の中の文字列（`CustomName`・看板の `messages`・表示エンティティの `text`・アイテムの `display`・本の `pages`）は境界の正規化が、
ルートテーブルの `set_name`・`set_lore`・`set_nbt` は `readLootTable` が直す。`{"text":null}` など 1.20.2 も読まないテキストの行は、構文エラーとして報告する。

テキスト形式の境目は安定リリース1.21.4と1.21.5で確認した。`textFormatFor` は
DataVersion 4325、パック形式71を境にする。スナップショットでの最初の導入版は対象外。
JSON 指定時は JSON の文字列・配列・複合値の終端を読み、JSON 構文を検証してから
既存のテキスト中間表現へ正規化する。JSON 固有のエスケープを SNBT として先に拒否せず、
逆に SNBT 専用表記を JSON として受理することも防ぐ。

書き換えの候補は、旧 gamerule 名、旧 `minecraft:angle`（単一の角度）から新しい回転引数への対応、
JSON / SNBT のテキストから BE rawtext への変換（#62）。
安定リリースでは、回転引数の変更は1.21.9、調べたgamerule名の変更は1.21.11が最初だった。
BE側の正しい引数はこの比較では確定しない。追加の実測なしに一律置換しない。
旧文法の `minecraft:color` と現行の `minecraft:team_color` は色名と `reset` を読み、
装飾名 `bold` を色として受理しない。

## 対象版の追加による集計の変化（#70）

2026-11-16、同じ19本のローカルコーパス115,487行を追加前後で再集計した。
マクロ3,630行はパース対象から分離する。コマンド本文・作品名は掲載しない。

| 区分 | 追加前 | 追加後 |
| --- | ---: | ---: |
| 文法なし | 26,903 | 18,924 |
| パース対象 | 84,954 | 92,933 |
| パース成功 | 84,905 | 92,875 |

追加したDataVersion 3953は5,474行中5,470行、4903は2,505行中2,500行がパース成功。
両版の「文法なし」は0になった。残る18,924行は対象外のDataVersion 3465が5行、
3700が16,450行、版情報不明が2,469行（当時の対象・実装による集計）。近い版の文法で成功扱いにはしない。
これは構文を読めた行数であり、BEへの変換成功・ギミックの成立・クリア可能性は示さない（#47・#69）。

再現コマンドは上記 `dump_commands.py` と `parse-corpus.ts`。
