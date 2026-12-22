## `random` の範囲・成否・出力（#947）

Java 26.3 のサーバーに RCON でコマンドを送って測った（2026-12-20）。BDS との照合は [`datapack/random`](../../../scenarios/datapack/random.json) と [`convert/random-chain`](../../../scenarios/convert/random-chain.json)（3 回連続で一致）。BE に `random` コマンドはない（[#359](../27-地形とコマンドのブロック状態の対応差-111/20-random-team-bossbar-damage-rotate-forceload-recipe-ride-spectate-の-BE-の受け皿-359.md)）。

### 範囲と成否

`random value` と `random roll` は、最大 − 最小が 1 以上 2,147,483,646 以下のときだけ成功する。結果の値は引いた値。失敗すると `execute store` の成否と結果はどちらも 0 になる。

| 範囲 | Java の結果 |
| --- | --- |
| `1..2`、`-5..5`、`0..2147483646`、`1..2147483647`、`-2147483648..-2` | 成功 |
| `1..`、`..-2`（省いた端は int の限界） | 成功 |
| `5`、`5..5` | 失敗（`The range of the random value must be at least 1`） |
| `0..`、`..0`、`0..2147483647`、`-2147483648..-1`、`-2147483648..2147483647` | 失敗（`… must be at most 2147483647`） |
| `6..1` | 構文エラー |

### 出力

- `random value` は、実行者にだけ `Randomized value: 3` を返す。
- `random roll` は全員のチャットに `<実行者の名前> rolled 4 (from 1 to 6)` を出す。`execute store` を付けても、`send_command_feedback` が false でも出る。名前はプレイヤー名、防具立ては `Armor Stand`、名前のないコマンドブロックは `@`、`CustomName` を付けたコマンドブロックはその名前。範囲の失敗では出ない。サーバーのログ（`System chat:`）で確かめた。

### 乱数列（`sequence`）と `reset`

- `random reset a:det 7` の後に `random value 1..1000 a:det` を 8 回引くと、`reset` をやり直しても同じ 8 個の値になった。シードを省いた `random reset a:det` でも、やり直すたびに同じ値になった。
- `random reset <名前>` は、使ったことのない名前でも成功して 1。`random reset *` は成功して、消した乱数列の数（0 もある）。

### ランタイムの扱い

- `random value|roll <範囲>` はランタイムが `Math.random` で引く。範囲の成否は上の表と同じ。値の並びは Java と一致しない。`roll` は同じ形の英語の文を全員に送る。実行者がエンティティでなければ名前は常に `@`。`value` の実行者への表示は出さない。
- `random reset *` は何もせず成功し、結果は 0。
- 乱数列の名前かシードを指定した形は再現しない。行は失敗し、`DP_RUNTIME_COMMAND_RANDOM_SEQUENCE`・`CHAIN_RUNTIME_COMMAND_RANDOM_SEQUENCE` で変換レポートに出る。
