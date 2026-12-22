### `execute summon` の実行者・位置と失敗（#963）

Java 26.3 で記録し、BDS（版は `tools/servers.json`）のランタイムの結果と照合した。根拠は `scenarios/datapack/execute-summon`（必須 41 観測）と `scenarios/convert/execute-summon-chain`（コマンドブロックのチェーン）。

#### Java の動き

- 召喚したエンティティが後ろの修飾句と命令の `@s` になる。位置・向きは元のまま残る。`rotated 90 0 summon marker` の後の `^ ^ ^2` は 90 度の向きで決まり、`at @s` を足すと召喚した marker の向き（0, 0）で決まる
- 召喚した個体は、同じ行の後ろの条件やセレクタからすぐに選べる。後ろの条件（`unless entity @s`）が成り立たなくても、個体は残る
- `summon` を 2 つ並べると 2 体を召喚し、後の個体が実行者になる。`as` で 3 つに分かれた後の `summon` は、枝ごとに 1 体を召喚する
- `summon` の後ろに書いた `store … entity @s`・`store … score @s` は、召喚した個体に書く
- `execute summon <種類> if entity @s` のように、`run` がなくても召喚する
- ピースフルで `zombie` を召喚すると失敗する。後ろの命令は動かず、前に書いた `store success` にも書き込まない（元の値 9 のまま）。末尾の `run summon zombie` の失敗は 0 を書く

BE の結果は、どれも Java と一致した。

#### BE で召喚する種類

`marker`・`interaction`・表示エンティティは代替エンティティ、ほかは BE の対応する種類になる。照合したのは `marker`・`interaction`・`item_display`・`text_display`・`block_display`・`armor_stand`・`cow`・`end_crystal`・`zombie`（失敗だけ）。

BE で召喚できない種類と対応のない種類では、行のどの修飾句も実行せずに失敗する。変換レポートとランタイムの警告に種類と理由が出る。チェーンではそのブロックだけが失敗し、残りは動く（`falling_block` で確認）。

#### 再現

```sh
JE2BE_SCENARIO_IDS='["datapack/execute-summon","convert/execute-summon-chain"]' npx vitest run --config vitest.servers.config.ts packages/bridge/src/scenario/scenarios.servers.test.ts
```
