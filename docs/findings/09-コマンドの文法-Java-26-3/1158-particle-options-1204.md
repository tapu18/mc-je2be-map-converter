# Java 1.20.4 の粒子のオプション（#1158）

Java 1.20.4 の `particle` は、粒子 ID の後ろに空白区切りでオプションを書く。1.20.5 からは `dust{color:[…],scale:…}` のように SNBT で書き、旧形式は拒否される。`commands.json` の引数の型は両版とも `minecraft:particle` で、文法の木だけでは区別できない。

- 根拠: [`packages/bridge/src/versioned-grammar-particles.servers.test.ts`](../../../packages/bridge/src/versioned-grammar-particles.servers.test.ts)。1.20.4 と 1.20.5 の実サーバーの構文判定を、生成文法を使うパーサと突き合わせる。1.20.4 が保持する値は `area_effect_cloud` の `Particle` を `data get` で読んだ

## 形と対応する 1.20.5 のオプション

| 粒子 | 1.20.4 | 1.20.5 |
| --- | --- | --- |
| `dust` | `<r> <g> <b> <scale>` | `{color:[r,g,b],scale}` |
| `dust_color_transition` | `<r> <g> <b> <scale> <r> <g> <b>` | `{from_color,scale,to_color}` |
| `block`・`block_marker`・`falling_dust` | `<ブロック>[状態]` | `{block_state:{Name,Properties}}` |
| `item` | `<アイテム>{旧 NBT}` | `{item:{id,components}}` |
| `sculk_charge` | `<roll>`（小数） | `{roll}` |
| `shriek` | `<delay>`（整数） | `{delay}` |
| `vibration` | `<x> <y> <z> <到着までの tick>` | `{destination:{type:"minecraft:block",pos:[I;…]},arrival_in_ticks}` |

## 値の扱い

- オプションは省略できず、各語の前の空白は1つだけ。`dust  1 0 0 1`（空白2つ）、`dust 1e0 0 0 1`（指数表記）は読み込み失敗になる。
- `dust` と `dust_color_transition` の scale は、1.20.4 では範囲外も受理され 0.01〜4 に丸めて保持される。1.20.5 は範囲外を拒否するため、正規化では丸めた値を書く。色は丸められない。
- `vibration` の行き先は小数で書けるが、その点を含むブロックになる（`1.2 -2.7 3` は `1.50 -2.50 3.50`、つまりブロック `1 -3 3` の中心）。`~` は使えない。
- ブロックに NBT は付けられず、ブロックとアイテムのタグも使えない。
- 1.20.5 は `item` のスタックに残った `tag` を無視して読み込む。`HideFlags` など専用コンポーネントへの変換が未対応の旧 NBT は、この形のまま残す。
