# scoreboard operation の複数 source と enable（#446）

2026-12-03、Java 26.3 と BDS 1.26.66.1 で実測。
根拠は `scenarios/datapack/score-multiple-sources.json` と同名の `.java.json`。
`packages/bridge/src/runtime-context-ir.data.test.ts` は同じ Java 記録を中核へ直接照合する。

## 複数 source

距離順を固定した source 2体（2、3）と target 2体（20、40）で測定した。
全9演算（`=`、`+=`、`-=`、`*=`、`/=`、`%=`、`<`、`>`、`><`）で、
各 target に全 source を順に適用し、target ごとの最終値を合計して返した。
例えば `+=` は target が25と45、result は70。`/=` は3と6、result は9。

- swap は target が3と2、source が40と20、result は5。source の変更は後続 target に反映される。
- 同じ2体を targets/source の両方にした `+=` は7と20、result は27。最初に source の値を複製する動作ではない。
- source を2と0にした `/=` は最初の target が10になったところで失敗し、次の target は40のまま。store success/result は0。
- source が空なら失敗（store success/result は0）。未設定 source は0として作成される。

## enable

- trigger 基準の目的変数に対して、名前の保持者・エンティティのセレクタ・`@s` が使える。
- 未設定のスコアは0で作成する。既存値7は維持する。
- 新たに有効化した保持者の数を返す。2体の初回は2、同じ対象への再実行は失敗（store success/result は0）。
- 有効済み2体と未設定2体の混合では2を返す。
- reset 後は再び有効化できる。目的変数指定の reset と全スコアの reset を測定した。
- 空の対象、dummy 基準、未知の目的変数への enable は失敗（store success/result は0）。

## 再実行

```sh
npx vitest run packages/bridge/src/runtime-context-ir.data.test.ts
npx vitest run --config vitest.servers.config.ts packages/bridge/src/scenario/scenarios.servers.test.ts -t 'scenario datapack/(score-multiple-sources|score-selector-holders)'
```

## コーパスの計数

原本19マップを `scripts/dump_commands.py` で読み取った115,487行について、
source がセレクタの operation は324行。全て関数行で、コマンドブロックは0行だった。
重複は除外していない。通常行318とマクロ定義行6を含む。

| source | 通常行 | マクロ定義行 | 合計 |
| --- | ---: | ---: | ---: |
| `@s` | 252 | 5 | 257 |
| `@e` | 46 | 1 | 47 |
| `@a` | 20 | 0 | 20 |

operation 部分の1,514候補行を固定版の `CommandParser` で解析し、
`toCommandIR` の source ノードの selector.variable を数えた。
マクロ引数は調査用に数値1へ置換して解析したため、構文妥当性やマクロの実行回数を示す数値ではない。
匿名マップ番号別は0:8、1:88、11:7、12:38、16:164、18:19。
原文・マップ名は公開しない。集計は #446 の進捗コメントにも記録した。
