# LOAD ストラクチャーブロックの名前・赤石起動と再現（#1048）

Java 26.3、BDS 1.26.70.3、`@minecraft/server` 2.11.0 で 2026-12-19 に測った。

根拠の欄の意味は次のとおり。

- **Java**：[java.servers.test.ts](../../../poc/structure-block/java.servers.test.ts) と[結果](../../../poc/structure-block/results.java.json)
- **BDS**：[bedrock.servers.test.ts](../../../poc/structure-block/bedrock.servers.test.ts) と[結果](../../../poc/structure-block/results.bedrock.json)
- **関数**：[load-structure-block.json](../../../scenarios/datapack/load-structure-block.json)。Java の記録と変換後の BDS を比べる
- **手持ち**：[load-structure-item.json](../../../scenarios/datapack/load-structure-item.json)。同上
- **チェーン**：[load-structure-chain.json](../../../scenarios/convert/load-structure-chain.json)。同上

## Java の `name`

| 書く値 | 残る値 | 根拠 |
| --- | --- | --- |
| `"b"`・`":b"` | `"minecraft:b"`。書いた値と違うので、同じ命令をもう一度実行しても成功する | Java、関数 |
| `"minecraft:b"`・`"probe:missing"` | そのまま。2回目は失敗する。構造物がなくても書ける | Java |
| `"Bad Name"`・`"a:b:c"`・数・compound、`data remove` | `""`。命令は成功する | Java（compound 以外は関数も） |
| `set string` でアイテムの `custom_data` から | 文字列を ID として読む。数 `5` は `"minecraft:5"` になる。元のパスがなければ失敗し、名前は変わらない | Java（数以外は関数・手持ちも） |

`if data block … {name:"b"}` は `minecraft:b` に一致しない。名前空間を補わずに比べる（Java、関数）。

## Java の起動

- 6面のどれかに隣接する赤石ブロック・レバー・赤石トーチで、電源が入った瞬間に1回だけ配置する。配置は赤石を置いた命令の中で終わり、同じ関数の次の行から見える（Java、関数）。
- 電源が入っている間は、別の面に赤石を足しても、赤石を別の面へ移しても、名前を書き換えても配置しない。一度切れてから入ると再び配置する（Java。赤石の追加と入れ直しは関数も）。
- 1つの関数の中で2回入り切りすると、2回とも配置する（Java、関数）。
- 2ブロック離れた赤石、`setblock … strict`、電源のそばに後から置いた LOAD ブロックでは配置しない（Java。2ブロック離れた赤石は関数も）。
- 構造物がない名前や不正な名前では何も置かないが、`powered` は 1 になる。その後に名前を直しても配置しない（Java）。
- ブロック状態の `mode` が `load` でなければ、NBT の `mode` が `LOAD` でも配置しない（Java）。
- 配置した構造物に赤石ブロックが入っていれば、隣の LOAD ブロックも起動する（Java、関数）。
- 配置先のチャンクが読み込まれていなくても配置する。`data modify` の対象のブロックが読み込まれていなければ失敗する（Java）。

## BDS の前提

- `getRedstonePower()` は、赤石ブロックやレバーを置いてから1 tick 後か2 tick 後に変わった。どちらになるかは置いた tick の偶奇で決まり、1 tick ずらして置くと入れ替わる。名前のある LOAD ブロックは、どちらの場合もその1 tick 後に配置した（BDS の `powerAfter`。#1099）。
- 同じ tick の中で赤石を置いて消すと、BDS の LOAD ブロックは反応しない（BDS）。
- 名前のない LOAD ブロックは、電源が入っても何も置かない（BDS）。
- 読み込まれていないチャンクへの `structure load` は成功し、後で読み込むとブロックがあった（BDS）。

## BE での再現

- 変換器が、保存済みの LOAD ブロックの名前・オフセット・回転・反転・`ignoreEntities`・`powered` をディメンションと座標ごとの表に入れ、地形側の名前を空にする。配置はランタイムだけが行う。
- ランタイムが隣の電源の変化を命令の前後で比べ、命令の中で配置する。名前の読み書き、条件、二重・連鎖の起動、無回転と3方向の回転、反転、再起動後に再配置しないことが Java と一致した（関数）。
- `setblock` の赤石の組をもつコマンドブロックは、BE のコマンドだけで書ける場合もチェーンごとランタイムで実行する。後段の条件が配置結果を読み、条件付きブロックまで Java と一致した（チェーン）。
- ランタイムの命令で置いた床置きの赤石トーチも、命令の中で起動する。壁のトーチや回路の電源と、ランタイムの外で置いた電源は、巡回で `getRedstonePower()` を読んで起動する（チェーン）。命令の中では配置されない。ワールドを開いた直後に BDS のコンソールから置いた赤石ブロックでは、4 tick 後に配置を確認した（[load.servers.test.ts](../../../poc/world-generated-structures/load.servers.test.ts)）。

## 実際のマップ

`この家には玄関がない` を変換した（手元。変換レポートと生成したパックを確認。BDS での部屋の切り替えは未実施）。

- 保存済みの LOAD ブロック 11 個と `generated/` のテンプレート 14 個がすべて表に入り、LOAD ブロックの警告は出なかった。
- 部屋の名前をアイテムから書く関数 `room:open/place` の1行が、`execute on target` の未対応で失敗する。名前の書き込み自体は対応範囲にある。

## 制約

- BE では重ねられるアイテムに独自データを保存できない（[#966](966-stackable-item-data.md)）。棒の `custom_data` を名前の元にしたシナリオでは名前が変わらず、`carrot_on_a_stick` では Java と一致した（手持ち）。
- 防具立ての手持ちの `custom_data` は Script API から読めず、名前の元にできなかった。

## 測っていないこと

- コマンドで新しく置いた LOAD ブロック。変換したワールドに保存されていたものだけを扱う
- `integrity` が 1 未満の配置。変換レポートに `LOAD_BLOCK_UNSUPPORTED` を出す
