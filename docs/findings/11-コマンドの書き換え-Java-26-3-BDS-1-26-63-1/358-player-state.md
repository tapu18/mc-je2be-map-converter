# プレイヤー状態とスポーン命令（#358）

Java 26.3（固定 Fabric + Carpet）と BDS 1.26.66.1 で、次の変換シナリオを実行した。Java は偽プレイヤー、BE は GameTest の試験プレイヤーを用いる。根拠は各 JSON と同名の `.java.json`、書き換えは `packages/core/src/features/player/rewrite.ts`。

| シナリオ | 観測した結果 |
| --- | --- |
| `convert/player-clear` | 引数なし・対象だけで全所持品を除去。アイテム指定で diamond のみを除去。上限2で5個から3個に減る。上限0では5個を保持。対象アイテムなしも所持品を保持。条件付きチェーンの成否は除去あり1、上限0で所持あり1、所持なし0で一致 |
| `convert/player-experience` | points 12（単位省略を含む）はレベル1・レベル内5ポイント。levels 8 はレベル8・0ポイント。8 levels の後に -3 levels でレベル5・0ポイント。これらは一致 |
| `convert/player-spawnpoint` | 引数なし・対象だけ・座標付き・向き付きの4形について、保存した座標がそれぞれ 20 -60 20、22 -60 22、24 -60 24、26 -60 26 で一致 |
| `convert/world-spawn-default` | 実行位置 30 -60 30 で座標を省略し、ワールドの保存スポーン座標が一致 |
| `convert/world-spawn-position` | 座標指定 32 -60 32 が一致 |
| `convert/world-spawn-rotation` | 向き付き指定の座標 34 -60 34 が一致。向きは警告して落とす |

`spawnpoint` の座標省略は、Java が実行位置、BE が対象プレイヤー位置を使った。明示的な `~ ~ ~` を補うと一致した。BE GameTest は初期リスポーン地点を自動設定するため、試験では `Player.setSpawnPoint()` で解除してから実行する。観測対象は座標であり、死亡後の復活・向き・ディメンションの一致は確認していない。

`clear` の数値結果は Java で上限0の所持数照会として3・5・0を記録した。BE の現行変換器は `execute store result` 付きチェーンを unsupported とするため、BE では対応スコアを得られない。これを3つの `knownDiffs` にした。通常の除去と成否の照合は、この未対応チェーンから分けた。この3差分は #1316 で解消した（[実測](../05-コマンドの意味の違い/1316-clear-result.md)）。

`experience set` は現行 BE 出力がないため、Java の set levels 5 と set points 4 に対して BE は0のまま。この2差分を `knownDiffs` にした。set/query、負の points、clear の数値結果の実装は #550 に残す。clear の条件の再現は #417 / #180。

## コーパス集計

原本を変更せず `scripts/survey_corpus.py` で一時 JSONL を作り、固定版と旧版文法を使って集計した。公開ファイルには集計値と公式の文法形だけを載せる。

- 台帳の19形・433行を `uninvestigated` から外した。内訳は clear 236、spawnpoint 48、experience 141、setworldspawn 8。Issue 作成時の件数とは台帳の基準コミットが異なる。
- clear 236行中、コンポーネント/NBT条件付きは171行。ワイルドカードは79行、アイテムタグは0行。条件付きとワイルドカードは重複し得る。これらは理由付き unsupported にする。
- `tools/player-command-corpus.ts` は旧版の target(s)・angle を現在の形へ集約して551行を数えた。静的出力は180、unsupported は371、出力のうち警告付き13。別に構文不受理1行がある。
- 551と433の差は、標準台帳が旧版固有の文法キーを現在のキーに集約しないため。独自集計を標準台帳の頻度へ加算していない。
- 台帳の再生成時に、今回の4命令以外の既存判定は維持した。再生成で現れる summon 3形の機械判定変更は採用していない。

再現:

```sh
python3 -I scripts/survey_corpus.py /path/to/sample-map \
  --commands /tmp/358-commands.jsonl --definitions /tmp/358-definitions.jsonl > /tmp/358-inventory.json
npm run setup:grammars
node tools/player-command-corpus.ts /tmp/358-commands.jsonl
npx vitest run --config vitest.servers.config.ts \
  packages/bridge/src/scenario/scenarios.servers.test.ts -t 'scenario convert/(player-|world-spawn)'
```

Java の記録を更新するときだけ `JE2BE_RECORD=1` を付ける。Vanilla/Carpet 比較はプレイヤーなしのシナリオに限定し、今回のプレイヤー付きシナリオは除外する。

## ボタン操作経路

初回 CI（run 46882188006）の `playtest.servers.test.ts` は、新しい6シナリオで失敗した。シナリオをボタン操作に組み替える際に試験プレイヤーを引き継がず、独自の観測関数が players/worldSpawn を返していなかった。Playtest に players を引き継ぎ、両版で試験プレイヤーを生成し、シナリオの共通観測関数で照合するよう修正した。テストを対象外にはしていない。

ボタン経路の再現コマンド:

```sh
npx vitest run --config vitest.servers.config.ts   packages/bridge/src/playtest.servers.test.ts -t 'convert/(player-|world-spawn)'
```

GameTest の構造物を置いてプレイヤーを生成すると、ボタン経路の clear/experience/spawnpoint は BE 側で回路を実行できず、clear 後の所持品が全員空のままなどの差分が出た。`@minecraft/server-gametest` の単独 `spawnSimulatedPlayer` で構造物を置かない方式に変えると、clear と experience のボタン経路でも正解データに一致した（既知の5差分を除く）。この方式を通常シナリオとボタン経路で共用する。
