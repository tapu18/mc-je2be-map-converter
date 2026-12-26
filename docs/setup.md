# 変換だけに必要な準備（#731）

Java 版のワールドを変換するだけなら、開発・検証用の `setup:servers`（BDS・Fabric・Carpet を含み、Linux x64 専用）は要らない。
`setup:converter` が、変換に使う資材だけを `servers/` に用意する。

## 必要なもの

- Node.js 24 以上
- Java 25 以上（Chunker と Java 版のデータ生成に使う）。Linux x64 でなければ [Temurin](https://adoptium.net/temurin/releases/?version=25) などから入れる。Linux x64 では、見つからないとき固定版の JRE を `servers/jre` に取得する

## 手順

```sh
npm install
npm run setup:converter -- --accept-mojang-eula          # Java 26.3 のワールド用
npm run setup:converter -- --accept-mojang-eula 1.20.4   # 旧版のワールドは、その版も指定する
npm run build:runtime-host
npm run convert:world -- <配布ZIP>
```

## 更新したとき

`git pull` などで変換器を更新したら、変換の前に次を実行し直す。

```sh
npm install
npm run build:runtime-host                                # 毎回。変換するワールドに同梱するランタイムを今のソースから作り直す
npm run setup:converter -- --accept-mojang-eula           # 固定版（tools/servers.json の Java・Chunker、Geyser の対応表）が変わったとき
npm run setup:converter -- --accept-mojang-eula 1.20.4    # 旧版のワールドを変換するなら、その版も指定し直す
```

- ランタイムを作り直し忘れると、`convert:world` は変わったソースの名前と `npm run build:runtime-host` を示して止まる（`build:runtime-host` がソースのハッシュを `packages/runtime-host/pack/scripts/main.inputs.json` に記録し、変換の前に照合する。#1024）
- Geyser の対応表が固定版と違えば、期待する版・実際の版と `setup:converter` の再実行を示して止まる。資材が足りなければ、足りないファイルを示して止まる。どちらも、示されたコマンドを実行してから変換し直す
- `setup:converter` は取得済みの資材を検査して再利用するので、迷ったら実行し直してよい

## 対応する Java 版

指定できる版は、固定版（`tools/servers.json` の `java.version`）と `tools/java-grammars.json` の `versions` にある版。版と `DataVersion` の一覧は次で表示できる。

```sh
node --input-type=module -e "import { javaGrammarSources } from './packages/converter/src/java-grammars.ts'; for (const v of javaGrammarSources()) console.log(v.version, v.dataVersion)"
```

ワールドの版（`level.dat` の `DataVersion`）の文法が `servers/grammars/` になければ、`convert:world` はその版の `setup:converter` の指定方法を示して止まる。一覧にない版のワールドは、まだ変換できない。

## 入力と出力

- 入力は配布 ZIP か、`level.dat` のあるワールドのディレクトリ。ZIP は展開しなくてよい。`level.dat` を探し、その中だけを読む。なければ、ZIP の中の ZIP を2段まで探す
- ZIP にワールドが複数あれば、候補を表示して止まる。変換するものを展開し、そのディレクトリを指定する
- 出力先は `--out <出力.mcworld|ディレクトリ>` で指定する。省略すると、入力の隣に `<入力の名前>.mcworld` を作る（`map.zip` なら `map.mcworld`）。レポートは `<出力>.report.json` と `<出力>.report.md`。既にある出力は上書きしない
- ZIP 内の名前は UTF-8 と CP932（日本語版 Windows の ZIP）を読める。リンク、外へ出るパス、暗号化、上限を超える大きさの ZIP は変換しない
- 生成するパックは安定版の Script API だけを使うため、統合版で Beta APIs などの実験設定を有効にする必要はない

変換には Mojang が配布する `server.jar` から生成したデータを使う。[Minecraft EULA](https://aka.ms/MinecraftEULA) を読み、
同意する場合だけ `--accept-mojang-eula`（または環境変数 `JE2BE_ACCEPT_MOJANG_EULA=1`）を付ける。付けなければ、何も取得せずに終わる。
開発・検証用の `setup:servers`・`setup:grammars` と実サーバーテストは、所有者の承認に基づいて自動で同意する。

Windows の PowerShell 7・Windows PowerShell 5.1・コマンドプロンプトでも、上の `npm run` の書き方でオプションが届く（[確かめた範囲](#確かめた範囲)）。
ほかのシェルなどで `--` が取り除かれてオプションが届かない場合は、スクリプトを直接実行する。

```sh
node tools/setup-converter.ts --accept-mojang-eula
node packages/converter/src/cli.ts convert <配布ZIP>
```

| 用意するもの | 場所 |
| --- | --- |
| Chunker の CLI | `servers/tools/` |
| 指定した版と固定版の文法・ブロックの状態・`server.jar` | `servers/grammars/<版>/` |
| 固定版のデータ生成レポート | `servers/reports-<版>/` |
| Geyser の対応表と許諾表示 | `servers/mappings/` |

## Java の選び方

`setup:converter` と `convert:world` は次の順に探し、最初に使えるものを選ぶ（`packages/converter/src/java-runtime.ts`）。

1. `--java <java のパス>`。ファイルがなければ、ほかの Java で代用せずエラーにする
2. `servers/jre/bin/java`（Windows は `java.exe`）
3. `JAVA_HOME` の `bin`
4. `PATH`

3 と 4 は `java -version` で 25 以上と確かめたものだけを使う。見つからなければ、使えなかった Java とその版を表示する。

## Chunker のメモリ

`convert:world` は Chunker を `-Xmx2G` で動かす。メモリ不足で失敗する大型ワールドでは、環境変数 `JAVA_TOOL_OPTIONS`（または `JDK_JAVA_OPTIONS`・`_JAVA_OPTIONS`）に `-Xmx4G` などを指定する。これらにヒープ上限の指定があれば、既定値は付けない。

## 確かめた範囲

- 実測（Linux x64、2026-12-13、#731）: 空の `servers/` から `setup:converter` だけで Java 26.3 の配布マップ1本を変換した。変換レポートは `setup:servers` で用意した環境と、出力パスと変換器の版を除いて一致した
- 実測（Windows x64・macOS arm64、2026-12-20、#929）: GitHub Actions の `windows-latest` と `macos-latest` で、空の `servers/` から上の手順どおりに自作の合成ワールド（Java 26.3）を変換し、`.mcworld` と `.report.json`・`.report.md` ができた（[実行](https://github.com/tapu18/silkport/actions/runs/50514674276)）。詳細は [findings](findings/01-環境-サーバー/929-windows-macos-converter.md)
  - Java は Temurin 25 を `JAVA_HOME` から見つけた。Java 17 しかないときは、何も取得せずに入手先と `--java` を案内して終わった
  - `servers/` に BDS・Fabric・Carpet・JRE は取得されなかった
  - 空白を含むパスのワールドを変換できた
- 実測（Windows x64・macOS arm64、2026-12-23、#1174）: 同じ合成ワールドを、CP932 の名前・`\` 区切り・入れ子のフォルダの配布 ZIP（ZIP の名前も日本語）に包み、BE 側の TypeScript 実装を含む書き直しの束（`--rewrites`）と一緒に変換できた。書き直しは採用され、要対応の警告は 0 件だった（[実行](https://github.com/tapu18/silkport/actions/runs/51310378768)）。詳細は [findings](findings/01-環境-サーバー/1174-converter-os-zip-rewrites.md)
- 単体テスト（`java-runtime.test.ts`）: Windows の `java.exe`・`JAVA_HOME`・`Path` と macOS の探し方を、ファイルと版を模擬して確かめた

確かめていないもの: Intel の Mac、Arm 版 Windows、日本語を含むワールドのディレクトリのパス（ZIP の名前と ZIP の中の名前は #1174 で確かめた）、Windows・macOS での配布マップの変換。

同じ確認は [Converter OS ワークフロー](../.github/workflows/converter-os.yml)が自動的に行う。関係するパスを変えた PR では Windows だけを確かめ、macOS は関係するパスを変えた main への push と夜間（毎日 03:47 JST）で確かめる。PR が macOS ランナーの割り当てを数時間待ったため、macOS をマージの条件から外した（#1293、[findings](findings/01-環境-サーバー/1293-converter-os-macos-runner.md)）。手動では `gh workflow run converter-os.yml --ref <ブランチ>` で両方の OS を実行する。

## 同梱リソースパックの素材の権利

ワールドに `resources.zip` が同梱されていると、`item_display` が見せるアイテムのモデルとテクスチャが、形を変えて出力の `resource_packs/je2be_display/` に入る（#1639）。

- 素材の権利は、元の作品の作者（または作品が使う素材の作者）にある。Silkport の MIT ライセンスは及ばない
- 変換できることは、配布してよいことを意味しない。出力を人に渡すときは、ワールド本体と同じく作品の利用条件に従う。著作権表示や許諾文が条件なら、それも添える。変換器は、パックの中の `LICENSE` などを出力に写さない
- 開発に使う作品は[許諾台帳](world-permissions.md)の条件に従い、変換結果をリポジトリに入れない
