# data … entity の対象・NBT パスと BE での再現手段（#379）

配布マップ19本のうち、15本の **58,014行**で `data get|merge|modify|remove` の対象がエンティティだった。別に `data modify … from|string entity` の読み取り元が240行ある。うち133行は対象もエンティティなので、両方の行数に入る。[全件集計](data-entity-nbt-counts.json)には正規化したフィールド名、バニラの種類、件数を載せる。

## 集計結果

| 対象側の操作 | 行 | 作品 | 1作品での最多行数 |
| --- | ---: | ---: | ---: |
| `modify entity` | 56,575 | 8 | 55,636 |
| `merge entity` | 947 | 9 | 541 |
| `get entity` | 340 | 9 | 148 |
| `remove entity` | 152 | 9 | 94 |

main `77279b4` の台帳と、共通する使用済みの形について行数・作品数がすべて一致した。差の1行は旧版文法の `set from block sourcePos<minecraft:block_pos> sourcePath<minecraft:nbt_path>` 形で、固定 Java 26.3 の台帳では同じ位置の引数名が `source`。集計では旧版の形のまま残した。起票時の `731352c` より `modify` は784行、`get` は144行、`remove` は94行多い。旧台帳と現行台帳の文法なしの件数差については [#357 の比較](summon-nbt.md#1-数え方と台帳との突き合わせ)を参照。

| 対象の種類（上位および関連するもの） | 行 | 作品 |
| --- | ---: | ---: |
| 種類不明 | 56,333 | 12 |
| `item_display` | 990 | 4 |
| `text_display` | 422 | 7 |
| `item` | 81 | 7 |
| `interaction` | 33 | 4 |
| `area_effect_cloud` | 31 | 1 |
| `wandering_trader` | 26 | 1 |
| `player` | 17 | 4 |
| `marker` | 7 | 3 |

- `modify` の55,366行（1本）はすべてルート照合で、同じ行に `transformation[]` と `start_interpolation` の更新がある。対象の種類は静的に不明。フィールドから表示用の更新と推定する。これを除いた1,209行のうち、`text` が506行（4本）、`item` が219行（2本）。`merge` のトップレベルでは `transformation` 688行（5本）、`start_interpolation` 612行（2本）、`interpolation_duration` 155行（3本）、`text` 122行（3本）。
- `get` では `Pos[]` 107行（8本）、表示アイテムの任意の旧 `item.tag` 子パス75行（1本）、`Motion[]` 67行（1本）、`Health` 61行（3本）、`Rotation[]` 10行（4本）。`modify` の読み取り元は `from entity` 224行、`string entity` 16行。前者では `CustomName` が67行（2本）、`UUID` が48行（5本）。パス省略の全体読み取りは `get` 1行、`from` 2行。
- `remove` は `interaction` 96行（7本）、`attack` 49行（3本）、それぞれの `.player` が各2行（各1本）、`Item` 3行（1本）。クリック関連の149行には種類不明が119行ある。`height`・`width` の `merge` はそれぞれ種類不明が26行で、明示的な `interaction` は3行と1行。両フィールドは表示と当たり判定で扱いを分ける。

## BE での手段

分類名は [#357](summon-nbt.md#4-上位-10-キーの再現手段)と共通。`summon` の初期化と今回の操作は別の行として数えた。**Script** は固定版の型から書き込み口または読み取り口を確認できたもの、**保持**は仮想 NBT に載せるもの、**不可**は BE の実状態として一致する再現手段がこの範囲にないもの。初期化時だけの **引数** は今回の分類に使わない。同じパスでも種類・操作・読み書きの向きによって分類が変わる。

行番号は `@minecraft/server` **2.12.0-beta.1.26.66-stable** の `index.d.ts`。BDS **1.26.66.1** の実測は [#357 の結果](../../poc/summon-nbt/results.json)と [findings.md](../findings/27-地形とコマンドのブロック状態の対応差-111/19-summon-直後の-Script-API-による設定-357.md#summon-直後の-script-api-による設定357)を参照。型定義で入口が分かる場合も Java と同じ挙動になるかは実測待ちとした。

| パス（子パスを含む） | 分類 | 根拠と実装先 |
| --- | --- | --- |
| `Pos`、`Rotation` | Script | `location` 10059、`teleport` 11094、`getRotation` 10651、`setRotation` 11033。向きの即時読み戻しは #357 で実測済み。防具立てのピッチは時間がたつと戻る（#346）。部分更新と JE の座標・向きの反映は #380 で実測待ち。 |
| `Motion`、`FallDistance` | Script（速度）／不可（落下距離の実状態） | `getVelocity` 10688、`clearVelocity` 10391、`applyImpulse` 10319。絶対速度・単位・軸の対応と、位置更新後の落下挙動は #380 で実測待ち。落下距離専用の口は `Entity` の宣言に見当たらない。アイテム内の任意データは装備・アイテム側。 |
| `UUID`、`Dimension` | 保持（Java UUID）／Script（現在の dimension の読み取り） | BE の `Entity.id` は読み取り専用の文字列（9951）。Java の4整数は #345 の既存ホスト契約に従う。 `dimension` 9940 と `Dimension.id` 8575 から読む際は Java ID との対応を #380 で実測待ち。 |
| `CustomName`、`Tags`、`Fire` | Script | `nameTag` 10085、`addTag` 10246、`getTags` 10662、`removeTag` 10871。名前・追加したタグの読み戻しは #357 で実測。名前のテキスト成分は #347 と照合。`Fire` は `setOnFire` 10989、`extinguishFire` 10429、`onFireTicksRemaining` 13433。タグの置換・削除、火の tick と秒の変換は #381 で実測待ち。 |
| `OnGround` | Script（読み取り）／不可（実状態の直接書き込み） | `isOnGround` は読み取り専用（9993）。#381 で Java 側の書き込み結果と診断の妥当性を実測待ち。 |
| `Invisible`、`Glowing`、`Invulnerable`、`NoGravity`、`Silent`、`NoAI`、`PersistenceRequired`、`CanPickUpLoot`、`DeathLootTable`、`Fixed`、`FromBucket`、`IsImmuneToZombification`、`CanBreakDoors`、`Sitting` | Script（効果による透明化の候補）／保持（仮想値）／不可（汎用の実状態の直接書き込み） | 透明化の効果は `addEffect` 10184 で、防具立てでは #89 の実測あり。残りの汎用 setter は `Entity` の宣言に見当たらない。`initialPersistence` 29523 は召喚時のみ。`setProperty` 11018 や `triggerEvent` 11138 で扱える種類別の例外、保持で足りる観測、理由付き診断は #381 で実測待ち。 |
| `HandItems`、`ArmorItems`、`equipment`、装備ドロップ確率、`DisabledSlots`、`Inventory`、`EnderItems`、`SelectedItem` | Script／診断（#382） | [実測](../findings/38-エンティティの装備-インベントリ-アイテムの-NBT-382/01-エンティティの装備-インベントリ-アイテムの-NBT-382.md#エンティティの装備インベントリアイテムの-nbt382)。装備 API がない実測済みの種類では、単一スロットの成分なしスタックを `replaceitem` で更新し、既知の ID を持つ `hasitem` で ID と個数を確認する。旧版のリストでは ID 照合からの ID・個数読み取り、完全な1スロットへの代入、変更が1スロットに限られる固定長リストの代入を扱う。任意の装備スタックの列挙と複数スロットをまとめて変える原子的な操作は公開されていない。装備ドロップ確率と `DisabledSlots` に対応する実状態の入口は確認できなかった。村人・ピグリンの `Inventory` は読み書きし、プレイヤーの `Inventory`、`EnderItems`、`SelectedItem` は読み取りに限る。Java はプレイヤー NBT の書き込みを拒否する。旧版（1.21.4 まで）は防具とオフハンドを `Inventory` の旧スロット番号で読む。現行版ではそれらを `equipment`、選択中スタックを `SelectedItem` に出す。 |
| `Item`、`PickupDelay` | Script（落下スタックの読み取り・個体削除）／診断（#382） | [実測](../findings/38-エンティティの装備-インベントリ-アイテムの-NBT-382/01-エンティティの装備-インベントリ-アイテムの-NBT-382.md#エンティティの装備インベントリアイテムの-nbt382)。Java の落下個体は `remove Item` で消えるため BDS でも個体を削除する。更新のための再生成は別 ID を与え、拾得遅延を参照・設定できない。額縁は BDS ではブロックで、Item を公開するコンポーネントがない。旧 `Count` と未対応の成分を再現する道はこの範囲にない。 |
| `transformation`、`start_interpolation`、`interpolation_duration`、`teleport_duration`、`text`、`item`、`block_state`、`brightness`、`line_width`、`view_range`、`background`、`shadow`、`text_opacity`、`glow_color_override`、表示用 `height`・`width` | 保持。Script で見た目を近似する入口は一部あり | `setDynamicProperty` 10946 と `getDynamicProperty` 10530 での保持、`nameTag` による文字の表示は #357 で実測。`scale.value` 13951 は読み取り専用。補間、変形リストと複合体、成分付きの表示アイテム、テキストの部分更新、ブロック状態、描画境界と見た目は #383 で実測待ち。 |
| `attack`、`interaction`、当たり判定用 `height`・`width` | 保持（クリック情報・寸法）／当たり判定は実測待ち | BE のヒットと操作イベントは 25568・25877。Java と同じ tick・UUID で `.player` などを作り、削除後に照合できるかは #490。個体ごとの寸法は汎用 setter が見当たらず、代替の方式を同 Issue で検証する。 |
| `data`、パス省略の全体読み取り | 保持／Script の読み取り値との合成 | 動的プロパティで値を保持できることは #357 の実測。任意の子パスと全体読み取りは #492 で実測待ち。marker の担体は #484。 |
| `Health`、`active_effects`、`Owner`、`Tame` | Script（対象・成分が対応する場合）／保持（対応付けに必要な Java 値） | `EntityHealthComponent` 12163、`setCurrentValue` 11324、効果の追加・取得・削除 10184・10586・10856。投射物の `owner` 13577 と、飼い主の `tamedToPlayerId`・`tame(player)` 14237・14251 は別。UUID、効果の内容、解除や他種への適用は #492 で実測待ち。 |
| `XpLevel`、`Type`、`variant` | Script（読み取り候補）／保持または不可（対応する実状態がない部分） | プレイヤーの `level` 18552、`EntityVariantComponent.value` 14554。Java の種類内バリアントと BE の型・イベントの対応は #492 で実測待ち。 |
| `Thrower`、`Target`、`Steps`、`life`、`Offers`、`anger`、`Brain`、`Air`、`Age`、`DeathTime`、`DespawnDelay`、`ExplosionRadius`、`Fuse`、`ignited`、`weather_state`、`next_weather_age` | 保持（仮想値）／実状態は実測待ち | 汎用 `Entity` の宣言に直接対応する setter は見当たらない。種類固有の部品（例 `EntityAgeableComponent` 11198）や `triggerEvent` 11138 を調べ、実状態まで再現できるか、仮想値または診断にするかを #492 で決める。 |

アイテムの ID は、対応表でデータ値が0かつ BE の ID から一意に戻せるものに限る。例えば通常の棒とデバッグ棒は同じ BE ID を共有する。スタックから再現する成分は耐久値と、このランタイムが非スタック品に保存した `custom_data`・`custom_model_data`。他の成分や開始時の保存済みインベントリの復元はこの経路で保証しない。

保持できる値でも、AI・物理・表示への効果が観測される場合は Java と照合する。型がある API も対象個体で使えるとは限らない。特に `player`、全体読み取り、削除、複数フィールドのマージは、Java の成否と副作用を確認してから対応範囲を決める。

## 再集計手順

作業時点は main `77279b4`。同じ19本の非公開入力から、版情報付きのコマンドを抽出する。

```sh
node tools/agent-runner/prepare.ts
npm run setup:grammars
umask 077
scratch=$(mktemp -d /tmp/je2be-data-entity.XXXXXX)
python3 -I scripts/survey_corpus.py /path/to/sample-map \
  --commands "$scratch/commands.jsonl" --definitions "$scratch/definitions.jsonl" > "$scratch/inventory.json"
```

1. 一時ディレクトリ上の集計スクリプトで、`tools/summon-nbt-corpus.ts` と同様に `corpusContext` と `terminalShape` を使う。115,487行からマクロ3,630、版で解釈が異なる90、文法なし5、構文エラー2,373を除く。終端の `data` を調べるため `execute … run data` は含む。`execute if data`、`execute store`、`function … with entity`、`summon` 自体は別の調査範囲。
2. `data … entity` の対象と、`data modify` 内の `from|string|compute entity` の読み取り元を別々に拾う。読み取り元は宛先が storage 等の行も数える。対象の種類は正の具体的な `type=`、`@a/@p/@r`、直前までの `execute as` 等から分かる `@s` で分類する。タグや関数呼び出しを追って種類を補わない。種類不明は種類不明のまま集計する。
3. パース済みの `nbtPath` をキーで連結し、インデックス・全要素指定・リスト内照合を `[]` にまとめる。引数の元の文字位置でリスト照合かを判定し、照合するフィールドは別集計にする。ルートのフィルタだけなら「ルート照合」、パス省略なら「全体」。`merge entity` の SNBT はトップレベルと末端を別集計にし、リスト内の末端を `[]`、空リストと空の複合体をその位置の末端扱いとする。ルートを更新する `modify` のリテラル値も別集計にする。
4. ユーザー定義の子キーは `<任意>` にまとめる。対象・パス・フィールドの各表で同じ区分が1行に複数回出ても1回として数え、作品数は出現した ZIP の数を数える。公開する JSON の `lines` は行数、`maps` は作品数、`max` は1作品の最多行数。コマンド本文、SNBT の値、ZIP 名、作者のキー名は記録しない。
5. `形` を `docs/compatibility.jsonl` の `frequency` と突き合わせる。固定版にない旧版の引数名による1行は、台帳の行数に足さず差分として記録する。
