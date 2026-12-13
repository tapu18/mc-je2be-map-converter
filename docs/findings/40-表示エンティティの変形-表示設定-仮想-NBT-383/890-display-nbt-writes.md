## 表示エンティティの NBT の書き込み（#890）

Java 26.3 の記録と、変換後のランタイム（BDS 1.26.66.1）の `data get|modify|merge|remove entity`・`execute store … entity`・`from entity` を、[シナリオ](../../../scenarios/datapack/display-nbt.json)（操作 413 件）で照合した。必須観測 19 件が `knownDiffs` なしで3回続けて完全一致した（2026-12-13）。対象は `text`・`item`・`block_state`・`transformation`・補間・表示設定のキー。クライアント描画は観測に含まない。

### Java 26.3 の規則

| 対象 | 実測 |
| --- | --- |
| `text` の解読失敗・削除 | 前の文字を残す（召喚では空文字）。リストの解読できない要素は除く。数値だけの値と `{text:5}` は解読失敗 |
| `text` のスコア・セレクタ | 書いた時点で解決し、結果の文字を保存する。後からスコアを変えても文字は変わらない。値のないスコアは空文字。スコア名の `@s` と `*` は表示エンティティ自身を指す |
| `text` のスコア名が複数に一致、またはセレクタが不正 | 前の文字を残す |
| `text` のセレクタの結果 | 名前に `insertion` と `hover_event` が付く。既定の区切りは灰色の `", "`。`summon` の中のセレクタは (0, 0, 0) を起点に探す |
| `transformation` の回転 | 読み込むたびに float で正規化する。軸と角度の形は四元数で保存する。解読できない変形は全体を既定値にする |
| `start_interpolation` | 読み出せない。書くと常に「変化あり」になる |
| `teleport_duration` | 0〜59 に丸める |
| `item` | `count` が 1〜99 の外なら 1。短い ID と成分のキーに `minecraft:` を付ける。空気または ID なしは `item` が消える |
| 表示のキーをほかの種類に書く | 成功し、値は保存されない |

### Java 1.20.4 の形

`packages/bridge/src/scenario/display-legacy.servers.test.ts` は、同じコマンド列を Java 1.20.4 のサーバーと、1.20.4 から正規化したランタイムの中核（Node 上の仮のホスト）に流して成否・読み出し値・保存値を比べ、一致する。`item.Count`、`item.tag.CustomModelData`、`item.tag` の独自キー、JSON テキスト、`block_state {Name, Properties}` を含む。BDS には流していない。

- 同じブロックを `block_state set value {Name:…}` で入れ直すと「変化なし」で失敗する。26.3 はプロパティのないブロックを文字列で保存するため、変換ではその形を書く。
- `Name` のない `block_state` を `set` すると空気になる。

### BDS の投影

- 文字の形状は、書き込みのたびに同じ `TextPrimitive` の文字・位置・背景・拡大率を更新し、数は増えない（`packages/runtime-host/src/display.servers.test.ts`）。
- `Entity.setProperty` の結果は次の tick まで `getProperty` に現れない。同じ tick に別のモデルへ書いて戻すとき、`getProperty` と比べて省くと途中のモデルが残る。書き込みは毎回 `setProperty` を呼ぶ（`packages/bridge/src/display-model.servers.test.ts`）。

```sh
JE2BE_SCENARIO_IDS='["datapack/display-nbt"]' npx vitest run --config vitest.servers.config.ts packages/bridge/src/scenario/scenarios.servers.test.ts
```
