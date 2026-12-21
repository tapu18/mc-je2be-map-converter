### セレクタの `name=` が比べる名前（#1210）

Java 26.3 と BDS 1.26.70.3 で測った。根拠は次の3つ。

- `scenarios/datapack/selector-rotation-level-type-tag` の `scores.names`（70 観測。Java の記録と、BDS で動かしたランタイムの結果が一致する）
- `packages/bridge/src/java-default-health.servers.test.ts` の「種類とアイテムの英語名の表が name= と一致する」（ランタイムが持つ名前の表を、召喚できる種類と、名前が中身で変わらないアイテムの全件で Java と照合する）
- 下の「手で測った値」は、RCON と BDS のコンソールで一度だけ測り、自動テストにはしていない

#### Java

`name=X` は、エンティティの名前を書式のない文字列にしたものと完全一致で比べる。大文字と小文字を区別する。`name=!X` はその否定。

| 対象 | 比べる文字列 |
| --- | --- |
| プレイヤー | プレイヤー名 |
| `CustomName` がある | 成分の文字だけをつなげたもの。色・太字は無視し、`extra` は続けて読む。空文字の `CustomName` は `""` と一致し、種類の名前とは一致しない |
| `CustomName` がない | 種類の英語名（`Cow`、`Armor Stand`、`Primed TNT`、`Minecart with Chest`）。ID（`cow`）や空文字とは一致しない |
| `CustomName` がない落下アイテム | アイテムの英語名（`Diamond Sword`、`Steak`）。`item_name` があればその文字。`custom_name` は使わない。`Item` とは一致しない |

手で測った値:

- `CustomName` の成分: `translate` はサーバーの英語訳（`entity.minecraft.pig` → `Pig`）、訳のないキーは `fallback` かキーそのもの。`keybind` はキー名（`key.jump`）、`selector` は書いた文字（`@s`）、`score` と `nbt` は空文字。文字に含めた `§c` は残る
- 中身で名前が変わる種類: 村人は職業（`Farmer`、`Nitwit`、無職は `Villager`）、落下中のブロックは `Falling Sand` の形。行商人・ゾンビ村人・熱帯魚・`text_display` は中身によらず種類の名前
- 中身で名前が変わるアイテム: ポーション（`Potion of Swiftness`）、プレイヤーの頭（`Notch's Head`）。記入済みの本は題名ではなく `Written Book`
- 鍛冶型と旗の模様は、`item_name` 成分の翻訳キーの訳（`Smithing Template`・`Banner Pattern`）ではなく `Vex Armor Trim`・`Thing Banner Pattern` になる

#### BE の `name=`（手で測った値）

- `nameTag` と比べる。大文字と小文字を区別しない（`bessie` が `Bessie` に一致）
- 書式コードも比べる（`§cBess` の名前は `name=Bess` と一致しない）
- 名前のないエンティティの名前は空文字。`name=Sheep` は一致せず、`name=""` が一致する

#### 変換での扱い

- ランタイムは Java の規則で比べる。`kill`・`tag`・`effect`・`tp`・`tellraw` の対象も、プレイヤー以外を選び得る `name=` があればランタイムで選ぶ
- ランタイムが読めない名前（村人の職業、ボートの木材、落下中のブロック、ポーション・効果付きの矢・頭・盾・コンパスの落下アイテム、翻訳を含む `CustomName`）は、探している名前がそれに当たり得るときだけ命令を失敗させる。ほかの名前は不一致とわかるので続ける。変換レポートには `CHAIN_SELECTOR_NAME_TARGET`・`DP_SELECTOR_NAME_TARGET` が出る
- BE コマンドのまま残る `name=` のうち、プレイヤー以外を選び得るものは `CMD_SELECTOR_NAME`・`DP_SELECTOR_NAME` を出す
- 26.3 より前の版の Java では測っていない

#### 再現

```sh
JE2BE_SCENARIO_IDS='["datapack/selector-rotation-level-type-tag"]' npx vitest run --config vitest.servers.config.ts packages/bridge/src/scenario/scenarios.servers.test.ts
npx vitest run --config vitest.servers.config.ts packages/bridge/src/java-default-health.servers.test.ts
```
