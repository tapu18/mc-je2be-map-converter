# LOAD ストラクチャーブロックが置く構造物のエンティティと容器・書見台のデータ（#1067）

Java 26.3、BDS 1.26.70.3、`@minecraft/server` 2.11.0（Beta APIs 無効）で 2026-12-20 に測った。構造物はすべて自作の合成データ。

根拠の欄の意味は次のとおり。

- **関数**：[load-structure-contents.json](../../../scenarios/datapack/load-structure-contents.json)。Java の記録と変換後の BDS を比べる
- **実機**：[template-contents.servers.test.ts](../../../packages/runtime-host/src/template-contents.servers.test.ts)。Java と変換後の BDS を同じテストの中で比べる

## Java の配置

| 項目 | 結果 | 根拠 |
| --- | --- | --- |
| エンティティの位置 | 大きさ 1 の枠の中で回す。時計回り 90° は `(x, z)` → `(1 − z, x)`、180° は `(1 − x, 1 − z)`、反時計回り 90° は `(z, 1 − x)`。`FRONT_BACK` は `x` → `1 − x`、`LEFT_RIGHT` は `z` → `1 − z` を回転の前に行う | 関数 |
| ブロックの位置 | 上の式の 1 を 0 にしたもの | 関数 |
| エンティティの向き | yaw は `FRONT_BACK` で符号が逆になり、`LEFT_RIGHT` で `180 − yaw` になる。その後に回転の角度を足す | 関数 |
| 見える時点 | 赤石を置いた命令の中で終わる。同じ関数の次の行から、エンティティの選択も容器の中身も読める | 関数 |
| 再ロード | エンティティは消えず、新しい UUID の個体が増える。容器の `Items`・`lock`・`LootTable` は構造物の値に戻る | 関数 |
| `ignoreEntities: 1b` | エンティティは置かない。容器・鍵・本・飾り壺のデータは入る | 関数 |

## BDS の前提

- `kill @e` は `interaction` の代替エンティティに、原因 `selfDestruct` の被ダメージとして届く。`world.beforeEvents.entityHurt` でこれを取り消すと、`successCount` は 1 のまま個体が残る。取り消さなければ、その命令の直後から `@e` と `getEntities` で選ばれず、20〜40 tick 後に `isValid` が偽になる。`applyDamage` の原因は `none` だった（使い捨ての検証パックで測定。`#c.left` が 0 になることは関数で照合）。
- `.mcstructure` のブロックエンティティに入れた書見台の本・ページ、飾り壺のアイテム、チェストの `LootTable` は、`structure load` の後に保存データへ残る（実機）。

## BE での再現

- 変換器が構造物の ID ごとにエンティティと容器の表を作り、ランタイムが `structure load` の直後に位置と向きを直して置く。回転4方向、反転2種、`ignoreEntities` 0/1、使った後の再ロードで、位置・向き・個数・タグ選択・`kill`・容器・鍵・表・`data` が Java と一致した（関数）。
- `interaction` の当たり判定は、180° と反時計回り 90° の部屋で、大きさの違う2個の内側と外側あわせて 28 本の視線の当否が一致した。Java は Carpet の偽プレイヤーの右クリック、BDS は `getEntitiesFromRay` で測った（実機）。
- 書見台は本の題・著者・3ページの文と開いたページが、飾り壺は種類と個数が、保存データで構造物と一致した（実機）。
- 配置先のチャンクが読み込まれていなければ、エンティティと容器の復元を動的プロパティに残す。再起動してからチャンクを読み込むと1回だけ復元した（実機）。
- 再起動の後に、電源が入ったままの LOAD ブロックは配置し直さなかった（実機）。

## 実際のマップ

`map-03` の `generated/` のテンプレート 14 個を変換器に通した（手元。抽出結果の集計だけで、BDS での部屋の切り替えは未実施）。

- 11 個にエンティティか容器があり、`marker` 46、`block_display` 42、`interaction` 7、`text_display` 2、防具立て 1、容器 40（うちデータパックのルートテーブル 4、鍵 22）が表に入った。鍵の条件で復元できないものはなかった。
- 復元しない要素は、額縁・絵画と、エンドゲートウェイの行き先だった。

## 測っていないこと

- 実クライアントでの右クリックと、`.mcstructure` に入れたバニラの `LootTable` をプレイヤーが開いたときの中身
- 額縁・絵画、看板の文字、大きなチェストの中身、旗・ベッド・飾り壺の見た目。復元せず、変換レポートに `LOAD_CONTENTS_UNSUPPORTED` か `LOAD_CONTENTS_APPROXIMATED` を出す
