# .mcfunction の行末 `\` による継続行（#623）

Java 26.3 と 1.20.4（対象の最古の版）の実サーバーに、バイト列を直接書いた関数を置いて `reload` し、各関数の読み込みの成否、実行後のスコア・storage、読み込みエラーのログを記録した。両版の結果は同一だった。

- 根拠: [`packages/bridge/src/mcfunction-continuation.servers.test.ts`](../../../packages/bridge/src/mcfunction-continuation.servers.test.ts)、記録 [`mcfunction-continuation.java.json`](../../../packages/bridge/src/mcfunction-continuation.java.json)。同じテストで、変換器（`collectDatapacks`）が同梱する関数の集合が Java の読み込み結果と一致し、診断の行番号が下の規則どおりになることを確かめている
- 変換後の BDS 1.26.66.1 での照合: シナリオ [`datapack/line-continuation`](../../../scenarios/datapack/line-continuation.json)（通常のコマンド・コメント・マクロの継続）がスコアと storage で Java と完全一致した

## 規則

各物理行の前後の空白（タブを含む）を除いた後、行末が `\` なら、その `\` を消して次の物理行（前後の空白を除いたもの）をつなぐ。つないだ結果がまだ `\` で終われば繰り返す。コメント・マクロ・空行の判定は、つないだ後の論理行に対して行う。

| 確かめたこと | 関数の内容（`⏎` は改行） | Java の結果 |
| --- | --- | --- |
| `\` の前の空白、次の行の先頭の空白とタブ | `…value "a  \⏎\t  b"` | `"a  b"`（前の空白は残り、次の行の先頭は消える） |
| `\` の後ろの空白 | `…value "a\ \t⏎ b"` | `"ab"`（行の空白を除いてから判定するので継続になる） |
| 継続の途中のコメント風の行 | `…value "a\⏎# c\⏎b"` | `"a# cb"`（ただの文字としてつながる） |
| `\` で終わるコメント行 | `# head \⏎scoreboard … 1⏎scoreboard … 1` | 2行目はコメントに飲み込まれて実行されず、3行目は実行される |
| 継続の後の空行 | `… set empty_a lc 1\⏎⏎… set empty_b lc 2` | 空行で継続が終わり、両方が実行される |
| 空行で終わった継続の末尾の空白 | `… set trailing_space lc 1 \⏎⏎` | 読み込み失敗（`Incorrect argument for command`）。`say trailing \⏎⏎` のように最後の引数が残りを全部取る場合は読み込まれる |
| 3行以上の継続 | `scoreboard players \⏎  set \⏎  multi lc 3` | 実行される |
| 改行が CRLF・CR だけ | `…\␍⏎ …`、`…\␍ …` | どちらも継続になる |
| マクロ行の継続 | `$… "$(v) \⏎  x"`（`{v:"V"}`） | `"V x"` |
| マクロ変数を行をまたいで書く | `$… "$(\⏎v)"` | `"V"`（つないだ後に展開される） |
| `$` で始まる行へ続く通常の行 | `…value "a\⏎$(v)"` | `"a$(v)"`（マクロ行にならない。マクロかどうかは論理行の先頭で決まる） |
| 最終行の `\`（改行あり・なし） | `…1\⏎`、`…1\` | 読み込み失敗（`Line continuation at end of file`） |
| 最終行の `\` の後に空行 | `…1\⏎⏎` | 読み込まれ、実行される |

- 読み込みエラーは関数全体を失敗にする（その関数は `Unknown function` になる）。これは継続行以外の構文エラーと同じ。
- 継続した論理行の構文エラーは、論理行の**最初の物理行**の番号で報告される（`Whilst parsing command on line 2`。継続を含む行は2〜3行目）。変換器のレポートの `path:行` も同じ番号を使う。
- 1.20.1 には継続行もマクロ行もない（[実測](../23-Java-版別シナリオの記録-216/1668-effect-nbt.md#関数の行)、#1668）。

## 変換器の扱い

`packages/converter/src/mcfunction-lines.ts` が上の規則で論理行に分け、`collectDatapacks` はその論理行をパースする。最終行の `\` は `line continuation at end of file`（警告コード `DP_LINE_CONTINUATION_EOF`）として関数を同梱しない。共有のコマンドパーサは末尾の空白を読み飛ばす（コマンドブロックでの扱いは未確認、#13）ため、関数の論理行では、パースした最後の引数の後ろに空白が残る場合を `command parse failed` として扱う。
