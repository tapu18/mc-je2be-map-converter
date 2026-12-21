# LOAD ストラクチャーブロックが置く額縁・光る額縁（#1196）

Java 26.3、BDS 1.26.70.3、`@minecraft/server` 2.11.0（Beta APIs 無効）で 2026-12-21 に測った。構造物は自作の合成データ。

根拠の欄の意味は次のとおり。

- **Java**：[java.servers.test.ts](../../../poc/item-frame/java.servers.test.ts) と[結果](../../../poc/item-frame/results.java.json)
- **BDS**：[bedrock.servers.test.ts](../../../poc/item-frame/bedrock.servers.test.ts) と[結果](../../../poc/item-frame/results.bedrock.json)
- **通し**：[template-frames.servers.test.ts](../../../packages/runtime-host/src/template-frames.servers.test.ts)。Java の記録と、変換後のワールドを BDS で動かした結果を比べる。3 回連続で通った

構造物は、石 1 個の 6 面に額縁を 1 個ずつ（下・上・北・南・西・東、うち 2 個は光る額縁、1 個は空）付けたもの。アイテムの回転（`ItemRotation`）は額縁ごとに 0〜6 の別の値にした。

## Java の額縁

| 項目 | 結果 | 根拠 |
| --- | --- | --- |
| 位置 | テンプレートの `pos` を他のエンティティと同じく回転・反転し、その点を含むブロックに置く | Java |
| 向き（`Facing`） | 回転と反転に合わせて変わる。ただし回転 90°・270° と反転（`LEFT_RIGHT`・`FRONT_BACK`）の組み合わせでは、石の側面の 4 個の向きが石の側を向く（位置は反転してから回転し、向きは回転してから反転するため）。回転 0°・180° と反転、反転なしの回転では、すべて石と反対側を向く | Java、通し |
| `ItemRotation` | 回転でも反転でも変わらない | Java |
| `ignoreEntities: 1b` | 額縁を置かない | 通し |
| 同じ部屋をもう一度読み込む | 前の額縁が残り、同じブロックに 2 個ずつ（12 個）になる。アイテムは落ちない | Java、通し |
| `kill @e[tag=…]` の後に読み込む | `kill` で額縁は消え、アイテムは落ちない。読み込み後は 6 個 | Java、通し |
| 空気を保存した構造物を上に読み込む | 額縁は消えずに残る（6 個）。`kill` の後なら 0 個。どちらもアイテムは落ちない | Java、通し |

## BDS の額縁ブロック

- `.mcstructure` に `minecraft:frame`・`minecraft:glow_frame`（`facing_direction`・`item_frame_map_bit`・`item_frame_photo_bit`）とブロックエンティティ `ItemFrame`・`GlowItemFrame`（`Item`・`ItemRotation`（度）・`ItemDropChance`）を入れると、`structure load` でそのまま置ける（BDS）。
- `structure load` の回転では `facing_direction` が回り、`ItemRotation` は変わらない。反転（`x`・`z`）では `facing_direction` が反転し、`ItemRotation` の符号が逆になる（45 が -45）。4 回転×3 反転のすべてで、額縁は石と反対側を向いた（BDS）。
- アイテムの入った額縁を、同じ構造物の `structure load`、空気を保存した構造物の `structure load`、`setblock … air`、`fill … air replace glow_frame` で置き換えても、アイテムも額縁も落ちない。`setblock … air destroy` では中のアイテムと額縁が落ちる（BDS）。
- BE の額縁はブロックなので、`kill @e[tag=…]` では選ばれず、1 ブロックに 1 個しか置けない。

## BE での再現

- 変換器が、テンプレートの額縁を BE の額縁ブロックとして `.mcstructure` に入れる。アイテムはスクリプトで一意に扱える BE の ID にし、名前・説明文・壊れない設定・`can_break`・`can_place_on`・`custom_data` などを容器と同じ基準（#906）で補う。額縁のアイテムは 1 個にする。
- 額縁を含むテンプレートには、額縁のない構造物と、アイテムの回転を逆にした構造物（回転が 0°・180° 以外のアイテムがあるときだけ）も作る。ランタイムは `ignoreEntities` が 1 なら額縁のない方を、反転するなら回転を逆にした方を読み込む。
- 4 回転×3 反転で、位置・光るかどうか・アイテム・名前・アイテムの回転は Java と一致した。向きは、上の Java の 4 組の側面の 4 個を除いて一致した（通し）。
- 同じ部屋をもう一度読み込むと、BE では額縁が 6 個のまま（Java は 12 個）。空気の構造物を `kill` なしで上に読み込むと、BE では額縁が消える（Java は残る）。`kill` の後に読み込む場合と `ignoreEntities: 1b` は一致した。どの場合も落ちたアイテムはなかった（通し）。
- （#1203 で変更。ほかのブロックと同じ位置の額縁は、描けるアイテムなら[表示エンティティで見せる](1203-frames-sharing-blocks.md)）ほかのブロック（看板・レバー・ボタン・トリップワイヤーフック・トラップドアなど）と同じ位置の額縁、1 ブロックに 2 個目以降の額縁、範囲外の額縁は置かず、`LOAD_CONTENTS_UNSUPPORTED` に出す。`Invisible`・`Fixed`・`Invulnerable`・`Tags`・`CustomName` は `LOAD_CONTENTS_APPROXIMATED` に出す。1 個しか重ねられないアイテムの成分（初期化パックの動的プロパティに入れるもの）と、エンチャント・本の中身・地図など補わない成分は `LOAD_CONTENTS_UNSUPPORTED` に出す。

## 実際のマップ

`map-03` を変換器の解析（`analyzeWorldConversion`）にかけた（手元。BDS での部屋の切り替えは未実施）。部屋テンプレート 5 個の額縁 26 個のうち、空気の位置にある 9 個（図書室の光る額縁 6 個、寝室の 3 個）が構造物に入り、額縁の `LOAD_CONTENTS_UNSUPPORTED`（「構造物の読み込みでは生成しない」）は出なくなった。残る 17 個は、トリップワイヤーフック・レバー・看板・ボタン・トラップドアと同じブロックにあり、要対応として出る。うち 2 個は手がかりの可視の額縁（浴室のレバーの位置の `gold_block`、ガレージの看板の位置の `emerald_block`）。

## 測っていないこと

- 実クライアントでの額縁の見た目とアイテムの回転の見え方
- `ItemRotation` の同じ値が、両エディションで同じ角度に見えるか（Chunker の変換と同じ 45 倍の対応を使った）
- BE で、プレイヤーが構造物の額縁を壊したりアイテムを取ったりしたときの扱い
- 地図・エンチャント付きのアイテムを入れた構造物の額縁
